//! One short-lived PDF.js process per server for consecutive preview requests.
//! Only framed bytes pass through the pipes. The renderer cannot choose a
//! source path or an account, and never writes to the database.
use super::{Previews, pdf_command};
use crate::db::{Error, Result};
use axum::body::Bytes;
use std::{
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex,
    time::{sleep, timeout},
};

pub(super) const SOURCE_LIMIT: usize = 96 * 1024 * 1024;
const JPEG_LIMIT: usize = 256 * 1024;
const IDLE: Duration = Duration::from_secs(15);
const RENDER_TIME: Duration = Duration::from_secs(12);
const BATCH_LIMIT: usize = 192 * 1024 * 1024;
const JOB_LIMIT: u32 = 16;

pub(super) struct Renderer {
    child: Child,
    input: ChildStdin,
    output: ChildStdout,
    owner: i64,
    jobs: u32,
    bytes: usize,
    last: Instant,
}

impl Renderer {
    fn start(owner: i64) -> Result<Self> {
        let mut child = Command::from(pdf_command()?)
            .arg("--preview-stream")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(Error::internal)?;
        Ok(Self {
            input: child.stdin.take().expect("piped stdin"),
            output: child.stdout.take().expect("piped stdout"),
            child,
            owner,
            jobs: 0,
            bytes: 0,
            last: Instant::now(),
        })
    }

    fn reusable(&mut self, owner: i64, len: usize) -> bool {
        self.owner == owner
            && self.jobs < JOB_LIMIT
            && self.bytes + len <= BATCH_LIMIT
            && self.last.elapsed() < IDLE
            && matches!(self.child.try_wait(), Ok(None))
    }

    async fn frame(&mut self, pdf: &[u8]) -> Result<Bytes> {
        self.jobs += 1;
        self.bytes += pdf.len();
        self.input.write_u32(self.jobs).await?;
        self.input.write_u32(pdf.len() as u32).await?;
        self.input.write_all(pdf).await?;
        self.input.flush().await?;
        let job = self.output.read_u32().await?;
        let len = self.output.read_u32().await? as usize;
        if job != self.jobs || !(4..=JPEG_LIMIT).contains(&len) {
            return Err(Error::bad("PDF 预览响应无效"));
        }
        let mut jpeg = vec![0; len];
        self.output.read_exact(&mut jpeg).await?;
        if !jpeg.starts_with(&[0xff, 0xd8]) || !jpeg.ends_with(&[0xff, 0xd9]) {
            return Err(Error::bad("无法生成图页预览"));
        }
        Ok(jpeg.into())
    }

    async fn stop(mut self) {
        let _ = self.child.kill().await;
    }
}

impl Previews {
    pub(super) async fn render(
        &mut self,
        shared: &Arc<Mutex<Self>>,
        owner: i64,
        pdf: &[u8],
    ) -> Result<Bytes> {
        if pdf.len() > SOURCE_LIMIT || !super::has_header(pdf) {
            return Err(Error::bad("PDF 无法生成预览"));
        }
        // Take ownership until the entire reply is verified. Cancellation
        // drops the process even if only part of a frame was transferred.
        let mut worker = match self.renderer.take() {
            Some(mut old) => {
                if old.reusable(owner, pdf.len()) {
                    old
                } else {
                    old.stop().await;
                    Renderer::start(owner)?
                }
            }
            None => Renderer::start(owner)?,
        };
        let jpeg = match timeout(RENDER_TIME, worker.frame(pdf)).await {
            Ok(Ok(bytes)) => bytes,
            result => {
                worker.stop().await;
                return Err(Error::bad(if result.is_err() {
                    "PDF 预览超时"
                } else {
                    "PDF 无法生成预览"
                }));
            }
        };
        if worker.jobs == JOB_LIMIT || worker.bytes >= BATCH_LIMIT {
            worker.stop().await;
        } else {
            worker.last = Instant::now();
            self.renderer = Some(worker);
            // An old timer cannot retire a new or recently used process.
            // No server/store handle is retained by the idle timer.
            let weak = Arc::downgrade(shared);
            tokio::spawn(async move {
                sleep(IDLE).await;
                if let Some(shared) = weak.upgrade() {
                    let mut previews = shared.lock().await;
                    if let Some(old) = previews.renderer.take_if(|w| w.last.elapsed() >= IDLE) {
                        old.stop().await;
                    }
                }
            });
        }
        Ok(jpeg)
    }
}
