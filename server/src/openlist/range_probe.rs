use super::*;
use crate::matroska_tracks::{PROBE_BYTES, PROCESSOR};
use axum::{body::Bytes, http::header};
use std::{collections::VecDeque, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

// FFmpeg reads in small bursts and can seek between track metadata and samples.
// Hold four pages locally; cap all upstream reads, including pages fetched again.
const PAGE: u64 = 256 * 1024;
const MAX_PAGES: usize = 128;

struct Reader<'a> {
    store: &'a Store,
    config: &'a Config,
    film: &'a File,
    access: &'a stream::Access,
    pages: VecDeque<(u64, Bytes)>,
    requests: usize,
    validator: Option<Option<header::HeaderValue>>,
}

impl Reader<'_> {
    async fn page(&mut self, start: u64) -> Result<Option<Bytes>> {
        if let Some((_, bytes)) = self.pages.iter().find(|(offset, _)| *offset == start) {
            return Ok(Some(bytes.clone()));
        }
        if self.requests == MAX_PAGES {
            return Ok(None);
        }
        self.requests += 1;
        let size = self.film.size as u64;
        let length = PAGE.min(size - start);
        let wanted = Some((start, start + length - 1));
        embedded::check_access(self.store, self.access, self.config).await?;
        let network = &self.store.nas;
        let url = stream::resolved_url(network, self.config, self.film).await?;
        let mut reply = stream::download(network, self.config, url, wanted).await?;
        let whole = reply.status() == StatusCode::OK;
        if whole && length != size {
            // This driver ignored Range. Drop the unconsumed body; the caller
            // can use its existing bounded whole-file staging path.
            stream::check_response(&reply, None, size, size)?;
            return Ok(None);
        }
        stream::check_response(&reply, if whole { None } else { wanted }, size, length)?;
        let validator = reply.headers().get(header::ETAG).cloned();
        if self
            .validator
            .as_ref()
            .is_some_and(|previous| *previous != validator)
        {
            return Err(changed());
        }
        self.validator = Some(validator);
        let mut page = Vec::with_capacity(length as usize);
        while let Some(chunk) = tokio::time::timeout(Duration::from_secs(15), reply.chunk())
            .await
            .map_err(|_| remote::unavailable())?
            .map_err(|_| remote::unavailable())?
        {
            if chunk.len() > length as usize - page.len() {
                return Err(remote::unavailable());
            }
            page.extend_from_slice(&chunk);
        }
        if page.len() != length as usize {
            return Err(remote::unavailable());
        }
        let page = Bytes::from(page);
        if self.pages.len() == 4 {
            self.pages.pop_front();
        }
        self.pages.push_back((start, page.clone()));
        Ok(Some(page))
    }
}

fn invalid() -> Error {
    Error::bad("无法读取影片的轨道目录")
}

pub(super) async fn read(
    s: &Store,
    config: &Config,
    film: &File,
    access: &stream::Access,
) -> Result<Option<Bytes>> {
    let _permit = s.nas.transfers.try_acquire().map_err(|_| busy())?;
    tokio::time::timeout(Duration::from_secs(120), probe(s, config, film, access))
        .await
        .map_err(|_| {
            Error(
                StatusCode::GATEWAY_TIMEOUT,
                "读取家庭存储影片轨道超时".into(),
            )
        })?
}

async fn probe(
    s: &Store,
    config: &Config,
    film: &File,
    access: &stream::Access,
) -> Result<Option<Bytes>> {
    let size = u64::try_from(film.size)
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(invalid)?;
    let demuxer = crate::video_remux::demuxer(&film.mime).ok_or_else(missing)?;
    let mut child = Command::new(PROCESSOR)
        .args([demuxer, "range-list"])
        .arg(size.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| Error(StatusCode::SERVICE_UNAVAILABLE, "影片轨道组件不可用".into()))?;
    let mut input = child.stdin.take().ok_or_else(invalid)?;
    let mut output = child.stdout.take().ok_or_else(invalid)?;
    let mut reader = Reader {
        store: s,
        config,
        film,
        access,
        pages: VecDeque::new(),
        requests: 0,
        validator: None,
    };
    for _ in 0..4096 {
        match output.read_u8().await.map_err(|_| invalid())? {
            b'R' => {
                let mut at = output.read_u64().await.map_err(|_| invalid())?;
                let n = output.read_u32().await.map_err(|_| invalid())? as u64;
                if n == 0 || n > 65_536 || at >= size || n > size - at {
                    return Err(invalid());
                }
                let end = at + n;
                while at < end {
                    let start = at - at % PAGE;
                    let Some(page) = reader.page(start).await? else {
                        return Ok(None);
                    };
                    let first = (at - start) as usize;
                    let count = (page.len() - first).min((end - at) as usize);
                    input
                        .write_all(&page[first..first + count])
                        .await
                        .map_err(|_| invalid())?;
                    at += count as u64;
                }
            }
            b'D' => {
                drop(input);
                let mut data = Vec::new();
                output
                    .take(PROBE_BYTES as u64 + 1)
                    .read_to_end(&mut data)
                    .await
                    .map_err(|_| invalid())?;
                if data.len() > PROBE_BYTES || !child.wait().await?.success() {
                    return Err(invalid());
                }
                return Ok(Some(Bytes::from(data)));
            }
            _ => return Err(invalid()),
        }
    }
    Ok(None)
}
