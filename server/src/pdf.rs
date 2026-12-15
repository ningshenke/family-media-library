use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
    format::{Book, Page},
    library::read_book,
    video_stream::{Slice, range},
};
use axum::{
    Json,
    body::{Body, Bytes},
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::Response,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    io::{Read, Seek, Write},
    path::{Path as FsPath, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};

#[derive(Deserialize, Serialize)]
pub struct Entry {
    title: String,
    page: u32,
    depth: u32,
}
pub struct Index {
    pub outline: Vec<Entry>,
    pub reflow: bool,
}
#[derive(Deserialize)]
struct Extraction {
    title: String,
    pages: Vec<String>,
    outline: Vec<Entry>,
    reflow: bool,
}

fn component() -> PathBuf {
    std::env::var_os("READER_RS_PDF_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| FsPath::new("components").join("pdf"))
}

mod preview;

fn has_header(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(1024)]
        .windows(5)
        .any(|s| s == b"%PDF-")
}

fn pdf_command() -> Result<Command> {
    let root = component();
    if !root.join("extract.mjs").is_file() {
        return Err(Error::internal("PDF 组件目录缺失"));
    }
    let mut cmd = Command::new(std::env::var_os("READER_RS_NODE").unwrap_or_else(|| "node".into()));
    cmd.arg("--max-old-space-size=320")
        .arg("--disable-warning=ExperimentalWarning")
        .arg("extract.mjs")
        .current_dir(&root)
        .env_clear();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    for key in [
        "SystemRoot",
        "WINDIR",
        "PATH",
        "TEMP",
        "TMP",
        "TMPDIR",
        "LD_LIBRARY_PATH",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    Ok(cmd)
}

fn run_pdf(bytes: &[u8]) -> Result<std::fs::File> {
    if !has_header(bytes) {
        return Err(Error::bad("文件没有有效的 PDF 标头"));
    }
    let (seconds, limit) = (120, 48 * 1024 * 1024);
    let mut cmd = pdf_command()?;
    let mut input = tempfile::tempfile()?;
    input.write_all(bytes)?;
    input.rewind()?;
    let mut output = tempfile::tempfile()?;
    let mut errors = tempfile::tempfile()?;
    let mut child = cmd
        .stdin(input)
        .stdout(Stdio::from(output.try_clone()?))
        .stderr(Stdio::from(errors.try_clone()?))
        .spawn()
        .map_err(|e| Error::internal(format!("无法启动 PDF.js 子进程: {e}")))?;
    let start = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if start.elapsed() > Duration::from_secs(seconds)
            || output.metadata()?.len() > limit
            || errors.metadata()?.len() > 1024 * 1024
        {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Error::bad("PDF 索引超过时间或输出上限"));
        }
        std::thread::sleep(Duration::from_millis(30));
    };
    if !status.success() {
        errors.rewind()?;
        let mut log = String::new();
        let _ = errors.take(4096).read_to_string(&mut log);
        if log.contains("ERR_MODULE_NOT_FOUND")
            || log.contains("Cannot find")
            || log.contains("DOMMatrix is not defined")
        {
            return Err(Error::internal(
                "PDF.js 组件不完整，请在 components/pdf 执行 npm ci",
            ));
        }
        return Err(Error::bad(if log.contains("PDF 需要密码") {
            "此 PDF 需要密码，请使用可打开的原件"
        } else {
            "PDF 无法解析，或超过索引限制"
        }));
    }
    if output.metadata()?.len() > limit {
        return Err(Error::bad("PDF 文字索引超过限制"));
    }
    output.rewind()?;
    Ok(output)
}

pub fn extract(bytes: &[u8], book: &mut Book) -> Result<()> {
    let output = run_pdf(bytes)?;
    let result: Extraction = serde_json::from_reader(output)
        .map_err(|_| Error::internal("PDF 索引子进程返回了无效结果"))?;
    if result.pages.is_empty() || result.pages.len() > 10000 {
        return Err(Error::bad("PDF 页数无效"));
    }
    if !result.title.trim().is_empty() {
        book.title = result.title.trim().chars().take(240).collect();
    }
    for (n, body) in result.pages.into_iter().enumerate() {
        let heading = result
            .outline
            .iter()
            .find(|e| e.page as usize == n)
            .map(|e| e.title.clone())
            .or_else(|| {
                if result.outline.is_empty() || n == 0 {
                    Some(format!("第 {} 页", n + 1))
                } else {
                    None
                }
            });
        book.pages.push(Page { heading, body });
    }
    book.pdf = Some(Index {
        outline: result.outline,
        reflow: result.reflow,
    });
    Ok(())
}

struct Snapshot {
    id: String,
    path: PathBuf,
    modified: Option<SystemTime>,
    source_size: u64,
    bytes: Bytes,
}
#[derive(Default)]
pub struct Originals(Mutex<VecDeque<Snapshot>>);
impl Originals {
    fn bytes(&self, db: &Connection, root: &FsPath, id: &str) -> Result<Bytes> {
        let mut cache = self.0.lock().map_err(Error::internal)?;
        match load_snapshot(db, root, id, &mut cache, false)? {
            Loaded::Cached(bytes) => Ok(bytes),
            Loaded::Source(source) => Ok(source.remember(&mut cache, 3, crate::format::PDF_LIMIT)),
        }
    }
}
enum Loaded {
    Cached(Bytes),
    Source(Snapshot),
}

impl Snapshot {
    fn remember(self, cache: &mut VecDeque<Self>, count: usize, capacity: usize) -> Bytes {
        let bytes = self.bytes.clone();
        while cache.len() >= count
            || cache.iter().map(|s| s.bytes.len()).sum::<usize>() + bytes.len() > capacity
        {
            if cache.pop_front().is_none() {
                break;
            }
        }
        cache.push_back(self);
        bytes
    }
}

fn load_snapshot(
    db: &Connection,
    root: &FsPath,
    id: &str,
    cache: &mut VecDeque<Snapshot>,
    preview: bool,
) -> Result<Loaded> {
    let mut q = db.prepare(
        "SELECT l.path FROM locations l JOIN pdf_books p ON p.book=l.book
            WHERE l.book=? ORDER BY l.path",
    )?;
    for name in q.query_map([id], |r| r.get::<_, String>(0))? {
        let Ok(path) = root.join(name?).canonicalize() else {
            continue;
        };
        if !path.starts_with(root) {
            continue;
        }
        let Ok(meta) = path.metadata() else { continue };
        let modified = meta.modified().ok();
        if let Some(i) = cache.iter().position(|s| {
            s.id == id
                && s.path == path
                && modified.is_some()
                && s.modified == modified
                && s.source_size == meta.len()
        }) {
            let s = cache.remove(i).expect("position exists");
            let bytes = s.bytes.clone();
            cache.push_back(s);
            return Ok(Loaded::Cached(bytes));
        }
        if preview && meta.len() > preview::SOURCE_LIMIT as u64 {
            continue;
        }
        let Ok(raw) = read_book(root, &path) else {
            continue;
        };
        if digest(&raw) != id {
            continue;
        }
        return Ok(Loaded::Source(Snapshot {
            id: id.into(),
            path,
            modified,
            source_size: meta.len(),
            bytes: Bytes::from(raw),
        }));
    }
    Err(Error(
        StatusCode::NOT_FOUND,
        "PDF 原件不可用或已变化，请重扫书库".into(),
    ))
}

// The reader's three original documents must survive a long preview scroll.
#[derive(Default)]
pub(crate) struct Previews {
    cache: VecDeque<Snapshot>,
    renderer: Option<preview::Renderer>,
}

pub async fn preview(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    let key = session(&headers)?;
    let root = store.books.clone();
    // Keep the serial permit through source verification and rendering,
    // but release the SQLite connection while waiting on the child.
    let mut previews = store.pdf_previews.clone().lock_owned().await;
    let auth = key.clone();
    let (mut previews, uid, loaded) = store
        .work(move |db| {
            let uid = user(db, &auth)?.id;
            crate::library::available(db, uid, &id)?;
            let loaded = load_snapshot(db, &root, &id, &mut previews.cache, true)?;
            Ok((previews, uid, loaded))
        })
        .await?;
    let data = match loaded {
        Loaded::Cached(bytes) => bytes,
        Loaded::Source(mut source) => {
            source.bytes = previews
                .render(&store.pdf_previews, uid, &source.bytes)
                .await?;
            let source = store
                .work(move |db| {
                    crate::library::available(db, user(db, &key)?.id, &source.id)?;
                    let unchanged = source.path.metadata().is_ok_and(|meta| {
                        meta.len() == source.source_size && meta.modified().ok() == source.modified
                    });
                    if !unchanged {
                        return Err(Error(
                            StatusCode::NOT_FOUND,
                            "PDF 原件已变化，请重扫书库".into(),
                        ));
                    }
                    Ok(source)
                })
                .await?;
            source.remember(&mut previews.cache, 96, 8 * 1024 * 1024)
        }
    };
    Response::builder()
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header("x-reader-sha256", digest(&data))
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Body::from(data))
        .map_err(Error::internal)
}

pub async fn content(
    State(store): State<Store>,
    Path(id): Path<String>,
    method: Method,
    h: HeaderMap,
) -> Result<Response> {
    let key = session(&h)?;
    let originals = store.pdf.clone();
    let root = store.books.clone();
    let etag = format!("\"{id}\"");
    let data = store
        .work(move |db| {
            crate::library::available(db, user(db, &key)?.id, &id)?;
            originals.bytes(db, &root, &id)
        })
        .await?;
    let size = data.len() as u64;
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, "application/pdf")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ETAG, &etag)
        .header(
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"book.pdf\"",
        );
    let part = if method == Method::GET
        && h.get(header::IF_RANGE)
            .is_none_or(|v| v.as_bytes() == etag.as_bytes())
    {
        h.get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .map_or(Slice::Full, |r| range(r, size))
    } else {
        Slice::Full
    };
    let (start, end) = match part {
        Slice::Full => (0, size),
        Slice::Unsatisfiable => {
            return response
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .body(Body::empty())
                .map_err(Error::internal);
        }
        Slice::Partial(start, end) => {
            response = response
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
            (start, end + 1)
        }
    };
    response
        .header(header::CONTENT_LENGTH, end - start)
        .body(if method == Method::HEAD {
            Body::empty()
        } else {
            Body::from(data.slice(start as usize..end as usize))
        })
        .map_err(Error::internal)
}

pub(crate) fn settings(db: &Connection, uid: i64, id: &str) -> Result<Option<Value>> {
    let row = db
        .query_row(
            "SELECT p.reflow, p.outline, c.mode, coalesce(m.mode,'default')
         FROM pdf_books p JOIN pdf_config c ON c.singleton=1
         LEFT JOIN pdf_preferences m ON m.user_id=? AND m.book=p.book WHERE p.book=?",
            params![uid, id],
            |r| {
                Ok((
                    r.get::<_, bool>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?;
    row.map(|(reflow, outline, default, choice)| {
        let outline: Vec<Entry> = serde_json::from_str(&outline).map_err(Error::internal)?;
        Ok(json!({"reflow": reflow, "outline": outline, "default": default, "choice": choice}))
    })
    .transpose()
}
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Original,
    Reflow,
    Default,
}
#[derive(Deserialize)]
pub struct Preference {
    mode: Mode,
}
fn name(mode: &Mode) -> &'static str {
    match mode {
        Mode::Original => "original",
        Mode::Reflow => "reflow",
        Mode::Default => "default",
    }
}
pub async fn preference(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(p): Json<Preference>,
) -> Result<Json<Value>> {
    let k = session(&h)?;
    store
        .work(move |db| {
            let uid = user(db, &k)?.id;
            crate::library::available(db, uid, &id)?;
            let mut view = settings(db, uid, &id)?
                .ok_or_else(|| Error(StatusCode::NOT_FOUND, "不是已入库的 PDF".into()))?;
            if p.mode == Mode::Reflow && view["reflow"] != true {
                return Err(Error::bad("这本 PDF 没有可重排的文字"));
            }
            if p.mode == Mode::Default {
                db.execute(
                    "DELETE FROM pdf_preferences WHERE user_id=? AND book=?",
                    params![uid, id],
                )?;
            } else {
                db.execute(
                    "INSERT INTO pdf_preferences(user_id,book,mode) VALUES(?,?,?)
                 ON CONFLICT(user_id,book) DO UPDATE SET mode=excluded.mode",
                    params![uid, id, name(&p.mode)],
                )?;
            }
            view["choice"] = name(&p.mode).into();
            Ok(Json(view))
        })
        .await
}
pub async fn default_mode(State(store): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    let k = session(&h)?;
    store
        .work(move |db| {
            user(db, &k)?.require_admin()?;
            let mode: String =
                db.query_row("SELECT mode FROM pdf_config WHERE singleton=1", [], |r| {
                    r.get(0)
                })?;
            Ok(Json(json!({"mode":mode})))
        })
        .await
}
pub async fn set_default(
    State(store): State<Store>,
    h: HeaderMap,
    Json(p): Json<Preference>,
) -> Result<StatusCode> {
    let k = session(&h)?;
    store
        .work(move |db| {
            user(db, &k)?.require_admin()?;
            if p.mode == Mode::Default {
                return Err(Error::bad("请选择原页或重排"));
            }
            db.execute(
                "UPDATE pdf_config SET mode=? WHERE singleton=1",
                [name(&p.mode)],
            )?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}

pub async fn asset(Path(path): Path<String>) -> Result<Response> {
    let (dir, file) = path
        .split_once('/')
        .ok_or_else(|| Error(StatusCode::NOT_FOUND, "资源不存在".into()))?;
    let valid = file.len() < 160
        && !file.starts_with('.')
        && file
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    let dir = match dir {
        "lib" if matches!(file, "pdf.min.mjs" | "pdf.worker.min.mjs") => "legacy/build",
        "cmaps" | "standard_fonts" | "wasm" | "iccs" if valid => dir,
        _ => return Err(Error(StatusCode::NOT_FOUND, "资源不存在".into())),
    };
    let mime = if file.ends_with(".mjs") || file.ends_with(".js") {
        "text/javascript"
    } else if file.ends_with(".wasm") {
        "application/wasm"
    } else {
        "application/octet-stream"
    };
    let root = component().join("node_modules/pdfjs-dist");
    let data = tokio::fs::read(root.join(dir).join(file))
        .await
        .map_err(|_| Error(StatusCode::NOT_FOUND, "PDF 组件资源不可用".into()))?;
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .body(Body::from(data))
        .map_err(Error::internal)
}
