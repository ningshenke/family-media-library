use crate::{
    auth::{session, token, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Path as ApiPath, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{File, Metadata},
    io::{Read, Seek, SeekFrom},
    path::Path,
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    time::UNIX_EPOCH,
};
use walkdir::WalkDir;

#[derive(Clone, Serialize)]
pub struct Problem {
    path: String,
    reason: String,
}

#[derive(Clone, Serialize)]
pub struct Report {
    id: String,
    phase: &'static str,
    indexed: u64,
    failed: u64,
    bytes: u64,
    current: String,
    message: String,
    errors: Vec<Problem>,
}
impl Default for Report {
    fn default() -> Self {
        Self {
            id: String::new(),
            phase: "idle",
            indexed: 0,
            failed: 0,
            bytes: 0,
            current: String::new(),
            message: String::new(),
            errors: Vec::new(),
        }
    }
}
#[derive(Default)]
pub struct Scanner {
    report: Mutex<Report>,
    cancelled: AtomicBool,
}
impl Scanner {
    fn lock(&self) -> Result<MutexGuard<'_, Report>> {
        self.report.lock().map_err(Error::internal)
    }
    fn begin(&self) -> Result<Report> {
        let mut state = self.lock()?;
        if matches!(state.phase, "running" | "publishing") {
            return Err(Error::conflict("已有视频扫描任务正在运行"));
        }
        self.cancelled.store(false, Ordering::Relaxed);
        *state = Report {
            id: token(),
            phase: "running",
            ..Default::default()
        };
        Ok(state.clone())
    }
    fn check_cancel(&self) -> Result<()> {
        if self.cancelled.load(Ordering::Relaxed) {
            return Err(Error::conflict("扫描已取消"));
        }
        Ok(())
    }
    fn publish(&self) -> Result<()> {
        let mut state = self.lock()?;
        self.check_cancel()?;
        state.phase = "publishing";
        state.current.clear();
        Ok(())
    }
    fn finish(&self, result: Result<()>) {
        if let Ok(mut state) = self.lock() {
            state.current.clear();
            match result {
                Ok(()) => state.phase = "complete",
                Err(e) => {
                    state.phase = if self.cancelled.load(Ordering::Relaxed) {
                        "cancelled"
                    } else {
                        "failed"
                    };
                    state.message = e.1;
                }
            }
        }
    }
}

pub fn modified_ns(meta: &Metadata) -> Result<i64> {
    let delta = meta.modified()?.duration_since(UNIX_EPOCH);
    let nanos = match delta {
        Ok(d) => d.as_nanos() as i128,
        Err(e) => -(e.duration().as_nanos() as i128),
    };
    i64::try_from(nanos).map_err(Error::internal)
}
pub(crate) struct Scanned {
    pub path: String,
    pub title: String,
    pub id: String,
    pub mime: &'static str,
    pub size: i64,
    pub stamp: i64,
}
pub(crate) fn mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => Some("video/mp4"),
        "mov" => Some("video/quicktime"),
        "webm" => Some("video/webm"),
        "mkv" => Some(crate::video_remux::MIME),
        _ => None,
    }
}

// Older QuickTime movies may start with media data. Skip top-level payloads;
// fragmented movies can place the movie header before the first media fragment.
fn quicktime_movie(file: &mut File, size: u64) -> std::io::Result<bool> {
    let mut offset = 0;
    let mut end = size;
    let mut in_movie = false;
    for _ in 0..4096 {
        if end - offset < 8 {
            break;
        }
        file.seek(SeekFrom::Start(offset))?;
        let mut atom = [0u8; 8];
        file.read_exact(&mut atom)?;
        let mut header = 8;
        let length = match u32::from_be_bytes(atom[..4].try_into().unwrap()) {
            0 => end - offset,
            1 if end - offset >= 16 => {
                let mut large = [0u8; 8];
                file.read_exact(&mut large)?;
                header = 16;
                u64::from_be_bytes(large)
            }
            n => u64::from(n),
        };
        if length < header || length > end - offset {
            break;
        }
        if !in_movie && &atom[4..] == b"moov" {
            in_movie = true;
            end = offset + length;
            offset += header;
        } else if in_movie && matches!(&atom[4..], b"mvhd" | b"cmov") && length > header {
            return Ok(true);
        } else {
            offset += length;
        }
    }
    Ok(false)
}

pub(crate) fn inspect(
    root: &Path,
    path: &Path,
    relative: &str,
    mime: &'static str,
    mut counted: impl FnMut(u64) -> Result<()>,
) -> Result<Scanned> {
    let real = path.canonicalize()?;
    if !real.starts_with(root) {
        return Err(Error::bad("媒体路径不在挂载目录内"));
    }
    let mut file = File::open(real)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(Error::bad("不是普通文件"));
    }
    let stamp = modified_ns(&meta)?;
    let mut signature = [0u8; 12];
    if meta.len() < 12 {
        return Err(Error::bad("文件太短，无法识别媒体容器"));
    }
    file.read_exact(&mut signature)?;
    let valid = match mime {
        "audio/wav" => &signature[..4] == b"RIFF" && &signature[8..12] == b"WAVE",
        "audio/flac" => signature.starts_with(b"fLaC"),
        "audio/ogg" => signature.starts_with(b"OggS"),
        "audio/mpeg" => {
            signature.starts_with(b"ID3") || (signature[0] == 0xff && signature[1] & 0xe0 == 0xe0)
        }
        "video/quicktime" => {
            let movie = quicktime_movie(&mut file, meta.len())?;
            file.seek(SeekFrom::Start(signature.len() as u64))?;
            movie
        }
        "audio/mp4" | "video/mp4" => &signature[4..8] == b"ftyp",
        _ => signature.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
    };
    if !valid {
        return Err(Error::bad("文件头与媒体容器格式不符"));
    }
    let mut hash = Sha256::new();
    hash.update(signature);
    let mut buffer = vec![0u8; 256 * 1024];
    let mut bytes = 12u64;
    counted(bytes)?;
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        bytes += n as u64;
        counted(n as u64)?;
    }
    if bytes != meta.len() || modified_ns(&file.metadata()?)? != stamp {
        return Err(Error::conflict("媒体在扫描期间发生变化，请重新扫描"));
    }
    Ok(Scanned {
        path: relative.to_owned(),
        title: path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        id: hex::encode(hash.finalize()),
        mime,
        size: i64::try_from(bytes).map_err(Error::internal)?,
        stamp,
    })
}

impl Scanned {
    pub fn index(&self, db: &Connection) -> Result<()> {
        db.prepare_cached(
            "INSERT INTO videos(id,title,mime,size) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING",
        )?
        .execute(params![self.id, self.title, self.mime, self.size])?;
        db.prepare_cached(
            "INSERT INTO video_files(path,video,mtime_ns) VALUES(?,?,?) ON CONFLICT(path)
            DO UPDATE SET video=excluded.video,mtime_ns=excluded.mtime_ns",
        )?
        .execute(params![self.path, self.id, self.stamp])?;
        Ok(())
    }
}
pub(crate) fn catalog_permit(store: &Store) -> Result<tokio::sync::OwnedSemaphorePermit> {
    store
        .video_catalog
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::conflict("正在扫描视频或发布上传文件，请稍后重试"))
}

fn scan_directory(db: &mut Connection, root: &Path, scanner: &Scanner) -> Result<()> {
    let rules = crate::video_rules::read(db)?;
    let known = db
        .prepare("SELECT id FROM videos EXCEPT SELECT video FROM video_first_recognition")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<std::collections::HashSet<_>>>()?;
    let mut published_paths = std::collections::HashSet::new();
    if rules
        .values()
        .any(|r| r.mode == crate::video_rules::Mode::Ignore)
    {
        published_paths = db
            .prepare("SELECT path FROM video_files")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<_>>()?;
    }
    let mut catalog = Vec::new();
    let mut captions = Vec::new();
    let mut nfos = crate::video_recognition::Sidecars::default();
    let entries = WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.'));
    for entry in entries {
        scanner.check_cancel()?;
        let entry = entry.map_err(Error::internal)?;
        if !entry.file_type().is_file() {
            continue;
        }
        if entry
            .path()
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("nfo"))
        {
            nfos.add(
                entry
                    .path()
                    .strip_prefix(root)
                    .map_err(Error::internal)?
                    .to_owned(),
            );
            continue;
        }
        let movie = mime(entry.path());
        if movie.is_none() && crate::subtitle_text::format(entry.path()).is_none() {
            continue;
        }
        let relative = entry.path().strip_prefix(root).map_err(Error::internal)?;
        let Some(name) = relative.to_str() else {
            return Err(Error::bad("视频路径不能转换为 UTF-8，已保留上次扫描结果"));
        };
        let name = name.replace(std::path::MAIN_SEPARATOR, "/");
        let Some(mime) = movie else {
            captions.push(name);
            continue;
        };
        let parent = Path::new(&name).parent().unwrap_or(Path::new(""));
        if crate::video_rules::policy(&rules, parent)
            .is_some_and(|p| p.mode == crate::video_rules::Mode::Ignore)
            && !published_paths.contains(&name)
        {
            continue;
        }
        scanner.lock()?.current = name.clone();
        match inspect(root, entry.path(), &name, mime, |n| {
            scanner.check_cancel()?;
            scanner.lock()?.bytes += n;
            Ok(())
        }) {
            Ok(file) => {
                let folder = Path::new(&file.path).parent().unwrap_or(Path::new(""));
                if !known.contains(&file.id)
                    && crate::video_rules::policy(&rules, folder)
                        .is_some_and(|p| p.mode == crate::video_rules::Mode::Ignore)
                {
                    continue;
                }
                catalog.push(file);
                scanner.lock()?.indexed += 1;
            }
            Err(e) if e.0 == StatusCode::BAD_REQUEST => {
                let mut status = scanner.lock()?;
                status.failed += 1;
                if status.errors.len() < 32 {
                    status.errors.push(Problem {
                        path: name,
                        reason: e.1,
                    });
                }
            }
            Err(e) => return Err(e),
        }
    }
    let names = crate::video_subtitle::MovieNames::new(&catalog);
    let mut tracks = Vec::new();
    for path in captions {
        scanner.check_cancel()?;
        scanner.lock()?.current = path.clone();
        match names.inspect(root, &path) {
            Ok(Some(track)) => tracks.push(track),
            Ok(None) => {}
            Err(e) => {
                let mut report = scanner.lock()?;
                report.failed += 1;
                if report.errors.len() < 32 {
                    report.errors.push(Problem { path, reason: e.1 });
                }
            }
        }
    }
    // When identical bytes have several names, prefer sidecar evidence, then a stable path.
    catalog.sort_by(|a, b| a.path.cmp(&b.path));
    let mut recognized =
        std::collections::BTreeMap::<&str, crate::video_recognition::Detected>::new();
    for file in &catalog {
        scanner.check_cancel()?;
        let folder = Path::new(&file.path).parent().unwrap_or(Path::new(""));
        let mut rule = crate::video_rules::policy(&rules, folder);
        // Existing originals keep their last approved filename values, including an empty set.
        if known.contains(&file.id)
            && let Some(policy) = &mut rule
        {
            policy.filename = None;
        }
        if rule
            .as_ref()
            .is_some_and(|p| p.mode == crate::video_rules::Mode::Ignore)
        {
            continue;
        }
        match crate::video_recognition::recognize(root, file, &mut nfos, rule.as_ref()) {
            Ok(result) => {
                if recognized
                    .get(file.id.as_str())
                    .is_none_or(|old| result.priority > old.priority)
                {
                    recognized.insert(&file.id, result);
                }
            }
            Err(error) => {
                let mut report = scanner.lock()?;
                report.failed += 1;
                if report.errors.len() < 32 {
                    report.errors.push(Problem {
                        path: file.path.clone(),
                        reason: error.1,
                    });
                }
            }
        }
    }
    scanner.publish()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    crate::db::desktop_volume()?;
    tx.execute("DELETE FROM video_files", [])?;
    tx.execute("DELETE FROM video_subtitle_files", [])?;
    for file in &catalog {
        file.index(&tx)?;
    }
    for (id, mut results) in recognized {
        if known.contains(id) {
            results.retain_group(crate::video_recognition::Group::read(&tx, id)?);
        }
        results.index(&tx, id, !known.contains(id))?;
        tx.execute("DELETE FROM video_first_recognition WHERE video=?", [id])?;
    }
    for track in tracks {
        track.index(&tx)?;
    }
    crate::video_subtitle::retained_files(&tx, root)?;
    tx.commit()?;
    Ok(())
}

async fn admin(store: &Store, h: &HeaderMap) -> Result<()> {
    let key = session(h)?;
    store.work(move |db| user(db, &key)?.require_admin()).await
}
pub async fn start(
    State(store): State<Store>,
    headers: HeaderMap,
) -> Result<(StatusCode, Json<Report>)> {
    admin(&store, &headers).await?;
    let permit = catalog_permit(&store)?;
    let initial = store.video_scan.begin()?;
    let jobs = store.background_jobs.clone();
    jobs.spawn(async move {
        let root = store.videos.clone();
        let scanner = store.video_scan.clone();
        let result = store
            .work(move |db| {
                let _permit = permit;
                scan_directory(db, &root, &scanner)
            })
            .await;
        store.video_scan.finish(result);
    });
    Ok((StatusCode::ACCEPTED, Json(initial)))
}
pub async fn status(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Report>> {
    admin(&store, &headers).await?;
    Ok(Json(store.video_scan.lock()?.clone()))
}
pub async fn cancel(
    State(store): State<Store>,
    ApiPath(id): ApiPath<String>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    admin(&store, &headers).await?;
    let state = store.video_scan.lock()?;
    if state.id != id || state.phase != "running" {
        return Err(Error::conflict("任务已结束或正在提交结果"));
    }
    store.video_scan.cancelled.store(true, Ordering::Relaxed);
    Ok(StatusCode::NO_CONTENT)
}
