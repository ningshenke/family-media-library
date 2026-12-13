use crate::{
    db::{Error, Result},
    video_scan::modified_ns,
    video_stream::Original,
};
use axum::http::StatusCode;
use std::{
    collections::HashMap,
    env,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::sync::{Mutex, Semaphore};

pub(crate) const MIME: &str = "video/x-matroska";
pub(crate) fn demuxer(mime: &str) -> Option<&'static str> {
    match mime {
        "video/mp4" | "video/quicktime" => Some("mov"),
        MIME | "video/webm" => Some("matroska"),
        _ => None,
    }
}

pub(crate) fn needs_mp4(mime: &str) -> bool {
    matches!(mime, MIME | "video/quicktime")
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum Profile {
    #[default]
    Remux,
    Copy,
    H264,
    Picture(u8),
    Ass(u8),
    AssFile([u8; 32]),
}
impl Profile {
    pub fn encodes(self) -> bool {
        matches!(
            self,
            Self::H264 | Self::Picture(_) | Self::Ass(_) | Self::AssFile(_)
        )
    }
    pub fn name(self) -> String {
        match self {
            Self::Remux => "remux".into(),
            Self::Copy => "copy".into(),
            Self::H264 => "h264".into(),
            Self::Picture(slot) => format!("picture-{slot}"),
            Self::Ass(slot) => format!("ass-track-{slot}"),
            Self::AssFile(hash) => format!("ass-file-{}", hex::encode(hash)),
        }
    }
    pub fn ass(video: &str, track: &str) -> Result<Self> {
        if let Some(slot) = crate::matroska_tracks::index(video, track) {
            return Ok(Self::Ass(slot));
        }
        let mut hash = [0; 32];
        hex::decode_to_slice(track, &mut hash).map_err(|_| Error::bad("ASS 字幕标识无效"))?;
        Ok(Self::AssFile(hash))
    }
    pub fn stored(value: Option<String>) -> Result<Self> {
        match value.as_deref() {
            None => Ok(Self::Remux),
            Some("copy") => Ok(Self::Copy),
            Some("h264") => Ok(Self::H264),
            _ => Err(Error::bad("无效的播放格式")),
        }
    }
}
const MIB: u64 = 1024 * 1024;

pub(crate) struct Prepared {
    pub file: File,
    pub lease: Arc<CacheLease>,
}

pub(crate) struct CacheLease {
    generation: (u64, i64),
    digest: tokio::sync::OnceCell<String>,
}

impl Prepared {
    pub async fn download_tag(&self) -> Result<&str> {
        use sha2::{Digest, Sha256};
        use tokio::io::AsyncReadExt;
        let digest = self
            .lease
            .digest
            .get_or_try_init(|| async {
                let mut file = tokio::fs::File::from_std(self.file.try_clone()?);
                tokio::io::AsyncSeekExt::rewind(&mut file).await?;
                let mut hash = Sha256::new();
                let mut buffer = vec![0_u8; 256 * 1024];
                loop {
                    let count = file.read(&mut buffer).await?;
                    if count == 0 {
                        break;
                    }
                    hash.update(&buffer[..count]);
                }
                Ok::<_, Error>(format!("sha256-{}", hex::encode(hash.finalize())))
            })
            .await?;
        Ok(digest.as_str())
    }
}

#[derive(Default)]
struct OpenFiles(std::sync::Mutex<HashMap<PathBuf, Arc<CacheLease>>>);

impl OpenFiles {
    fn open(&self, path: &Path) -> Result<Option<Prepared>> {
        let (mut file, lease) = {
            let mut leases = self.0.lock().map_err(Error::internal)?;
            let file = match File::open(path) {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(e.into()),
            };
            let metadata = file.metadata()?;
            let generation = (metadata.len(), modified_ns(&metadata)?);
            if leases.len() >= 256 && !leases.contains_key(path) {
                leases.retain(|_, lease| Arc::strong_count(lease) > 1);
            }
            let lease = leases.entry(path.to_owned()).or_insert_with(|| {
                Arc::new(CacheLease {
                    generation,
                    digest: Default::default(),
                })
            });
            if lease.generation != generation {
                *lease = Arc::new(CacheLease {
                    generation,
                    digest: Default::default(),
                });
            }
            let lease = lease.clone();
            (file, lease)
        };
        if !complete_mp4(&mut file)? {
            return Ok(None);
        }
        file.rewind()?;
        Ok(Some(Prepared { file, lease }))
    }

    fn evict(&self, path: &Path) -> Result<bool> {
        let mut leases = self.0.lock().map_err(Error::internal)?;
        if leases
            .get(path)
            .is_some_and(|lease| Arc::strong_count(lease) > 1)
        {
            return Ok(false);
        }
        fs::remove_file(path)?;
        leases.remove(path);
        Ok(true)
    }
}

pub(crate) struct InputReservation<'a> {
    bytes: &'a AtomicU64,
    _slot: tokio::sync::SemaphorePermit<'a>,
}
impl Drop for InputReservation<'_> {
    fn drop(&mut self) {
        self.bytes.store(0, Ordering::Release);
    }
}

pub(crate) struct Cache {
    root: PathBuf,
    limit: u64,
    transcode_seconds: u64,
    cache_checked: Arc<std::sync::Mutex<bool>>,
    worker: Arc<Mutex<()>>,
    open_files: Arc<OpenFiles>,
    requests: Semaphore,
    nas_staging: Semaphore,
    staged_bytes: AtomicU64,
}

impl Cache {
    pub fn configured(data: &Path) -> Result<Self> {
        let mib = env::var("VIDEO_CACHE_MIB").unwrap_or_else(|_| "8192".into());
        let mib = mib
            .parse::<u64>()
            .ok()
            .filter(|n| (8..=1_048_576).contains(n))
            .ok_or_else(|| Error::bad("VIDEO_CACHE_MIB 需为 8 到 1048576 之间的整数"))?;
        let transcode_seconds = env::var("VIDEO_TRANSCODE_SECONDS")
            .unwrap_or_else(|_| "1800".into())
            .parse::<u64>()
            .ok()
            .filter(|n| (10..=7200).contains(n))
            .ok_or_else(|| Error::bad("VIDEO_TRANSCODE_SECONDS 需为 10 到 7200 之间的整数"))?;
        let root = env::var_os("VIDEO_CACHE_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| data.join("cache"));
        Ok(Self {
            root: root.join("mkv-mp4-v1"),
            limit: mib * MIB,
            transcode_seconds,
            cache_checked: Default::default(),
            worker: Arc::new(Mutex::new(())),
            requests: Semaphore::new(8),
            nas_staging: Semaphore::new(1),
            staged_bytes: AtomicU64::new(0),
            open_files: Default::default(),
        })
    }

    // Keep the single seekable NAS input anonymous on the configured video cache volume.
    pub(crate) async fn stage_input(
        &self,
        size: u64,
    ) -> Result<(tokio::fs::File, InputReservation<'_>)> {
        if size >= self.limit {
            return Err(Error(
                StatusCode::INSUFFICIENT_STORAGE,
                "原件和带字幕的副本需要同时放入视频缓存，请提高配额后重试".into(),
            ));
        }
        let slot = self.nas_staging.try_acquire().map_err(|_| {
            Error(
                StatusCode::TOO_MANY_REQUESTS,
                "正在准备另一部家庭存储影片，请稍后重试".into(),
            )
        })?;
        let worker = self.worker.clone().lock_owned().await;
        let root = self.root.clone();
        let open = self.open_files.clone();
        let capacity = self.limit;
        let (file, _worker) = tokio::task::spawn_blocking(move || {
            free_space(&root, capacity, size, &open, false)?;
            Ok::<_, Error>((tempfile::tempfile_in(root)?, worker))
        })
        .await
        .map_err(Error::internal)??;
        self.staged_bytes.store(size, Ordering::Release);
        Ok((
            tokio::fs::File::from_std(file),
            InputReservation {
                bytes: &self.staged_bytes,
                _slot: slot,
            },
        ))
    }

    pub async fn lookup(
        &self,
        id: &str,
        audio: Option<u8>,
        profile: Profile,
    ) -> Result<Option<Prepared>> {
        if !digest_name(id) {
            return Err(Error::bad("无效的视频标识"));
        }
        self.cached(
            &self
                .root
                .join(format!("{}.mp4", rendition(id, audio, profile))),
        )
        .await
    }
    pub async fn prepare(
        &self,
        id: &str,
        source: &Original,
        audio: Option<u8>,
        profile: Profile,
        script: Option<&str>,
    ) -> Result<Prepared> {
        if !digest_name(id) {
            return Err(Error::bad("无效的视频标识"));
        }
        let path = self
            .root
            .join(format!("{}.mp4", rendition(id, audio, profile)));
        if let Some(file) = self.cached(&path).await? {
            return Ok(file);
        }
        let _slot = self.requests.try_acquire().map_err(|_| {
            Error(
                StatusCode::TOO_MANY_REQUESTS,
                "视频准备队列已满，请稍后重试".into(),
            )
        })?;
        let worker = self.worker.clone().lock_owned().await;
        if let Some(file) = self.cached(&path).await? {
            return Ok(file);
        }

        let script = if let Profile::AssFile(_) = profile {
            use std::io::Write;
            let data = script.ok_or_else(|| Error::conflict("需重新读取 ASS 字幕"))?;
            let mut file = tempfile::NamedTempFile::new()?;
            file.write_all(data.as_bytes())?;
            Some(file)
        } else {
            None
        };
        let may_expand = audio.is_some() || profile.encodes();
        let capacity = self.limit - self.staged_bytes.load(Ordering::Acquire);
        let mut reserve = capacity.min(source.size.saturating_add((source.size / 8).max(4 * MIB)));
        let mut previous_budget = 0;
        let mut worker = worker;
        let staged = loop {
            let root = self.root.clone();
            let open_files = self.open_files.clone();
            let (staged, budget, guard) = tokio::task::spawn_blocking(move || {
                let (file, available) =
                    make_room(&root, capacity, reserve, &open_files, may_expand)?;
                Ok::<_, Error>((file, available, worker))
            })
            .await
            .map_err(Error::internal)??;
            worker = guard;
            if budget <= previous_budget {
                return Err(output_full());
            }
            if self
                .process(
                    source,
                    audio,
                    profile,
                    script.as_ref().map(|f| f.path()),
                    &staged,
                    budget,
                )
                .await?
            {
                break staged;
            }
            // A low-bitrate original can expand when its audio is converted to AAC.
            // On an output-size limit, retry once after reclaiming other idle renditions.
            if !may_expand || reserve == capacity || budget == capacity {
                return Err(output_full());
            }
            previous_budget = budget;
            reserve = capacity;
        };
        source.check_metadata()?;
        let open_files = self.open_files.clone();
        tokio::task::spawn_blocking(move || {
            let _worker = worker;
            let mut file = staged.reopen()?;
            if !complete_mp4(&mut file)? {
                return Err(Error::bad("未能生成完整的 MP4 播放文件"));
            }
            staged.as_file().sync_all()?;
            drop(file);
            staged.persist(&path).map_err(|e| Error::from(e.error))?;
            // Reopen by the published name. Some Docker Desktop bind mounts lose
            // metadata access on a descriptor opened before the rename.
            open_files
                .open(&path)?
                .ok_or_else(|| Error::conflict("播放文件已变化，请重新打开影片"))
        })
        .await
        .map_err(Error::internal)?
    }
    async fn process(
        &self,
        source: &Original,
        audio: Option<u8>,
        profile: Profile,
        script: Option<&Path>,
        staged: &tempfile::NamedTempFile,
        budget: u64,
    ) -> Result<bool> {
        let cpu_seconds = if audio.is_some() || profile.encodes() {
            self.transcode_seconds
        } else {
            300
        };
        let mut command = crate::video_worker::Worker::Remux.command()?;
        if let Some(path) = script {
            command.env("READER_ASS_SCRIPT", path);
        }
        let mut child = command
            .env("READER_AUDIO_CPU_SECONDS", cpu_seconds.to_string())
            .arg(budget.to_string())
            .arg(profile.name())
            .arg(demuxer(&source.mime).ok_or_else(|| Error::bad("不支持的视频容器"))?)
            .args(audio.map(|n| n.to_string()))
            .stdin(Stdio::from(source.file.try_clone()?))
            .stdout(Stdio::from(staged.reopen()?))
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| {
                Error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "无法启动视频转换组件，请检查家庭库安装".into(),
                )
            })?;
        let wall_seconds = if audio.is_some() || profile.encodes() {
            cpu_seconds + 30
        } else {
            600
        };
        let status = tokio::time::timeout(Duration::from_secs(wall_seconds), child.wait())
            .await
            .map_err(|_| {
                Error(
                    StatusCode::GATEWAY_TIMEOUT,
                    "准备播放副本超时，请稍后重试".into(),
                )
            })??;
        if status.code() == Some(6) {
            return Ok(false);
        }
        if !status.success() {
            #[cfg(unix)]
            {
                use std::os::unix::process::ExitStatusExt;
                if status.signal() == Some(9) {
                    return Err(Error(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "视频处理已被系统终止，请检查 CPU 时限或可用内存".into(),
                    ));
                }
            }
            return Err(match status.code() {
                #[cfg(windows)]
                Some(7) => Error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "无法启动 Windows 的 H.264 编码器。请检查媒体功能包，或改用可直接播放的版本。"
                        .into(),
                ),
                Some(3) => Error(
                    StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    "无法准备此影片的播放副本，请检查画面编码、分辨率和所选音轨".into(),
                ),
                Some(4) => Error(
                    StatusCode::INSUFFICIENT_STORAGE,
                    "视频准备超过缓存或处理资源上限，请检查缓存配额和可用空间".into(),
                ),
                Some(5) => Error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "无法启动受限的视频转换组件".into(),
                ),
                _ => Error::bad("影片内容不完整、格式不受支持或超过处理时限"),
            });
        }
        Ok(true)
    }

    async fn cached(&self, path: &Path) -> Result<Option<Prepared>> {
        let path = path.to_owned();
        let open_files = self.open_files.clone();
        let checked = self.cache_checked.clone();
        let root = self.root.clone();
        let capacity = self.limit;
        tokio::task::spawn_blocking(move || {
            // Run on first playback, including a warm hit after a quota reduction.
            // CLI setup and health commands can share the mount with a live server.
            let mut initialized = checked.lock().map_err(Error::internal)?;
            if !*initialized {
                free_space(&root, capacity, 0, &open_files, false)?;
                *initialized = true;
            }
            drop(initialized);
            open_files.open(&path)
        })
        .await
        .map_err(Error::internal)?
    }
}

fn output_full() -> Error {
    Error(
        StatusCode::INSUFFICIENT_STORAGE,
        "转换后的影片超过可用缓存，请提高视频缓存配额或稍后重试".into(),
    )
}

fn rendition(id: &str, audio: Option<u8>, profile: Profile) -> String {
    let id = if profile == Profile::Remux {
        id.to_owned()
    } else {
        format!("{}-{id}", profile.name())
    };
    match audio {
        Some(slot) => format!("{id}-a{slot}"),
        None => id.to_owned(),
    }
}

fn cached_name(name: &str) -> bool {
    if let Some(tail) = name.strip_prefix("ass-file-") {
        return tail
            .split_once('-')
            .is_some_and(|(hash, tail)| digest_name(hash) && cached_content_name(tail));
    }
    let name = if let Some(tail) = name
        .strip_prefix("picture-")
        .or_else(|| name.strip_prefix("ass-track-"))
    {
        let Some((number, tail)) = tail.split_once('-') else {
            return false;
        };
        if !number
            .parse::<u8>()
            .is_ok_and(|n| n < 64 && number == n.to_string())
        {
            return false;
        }
        return cached_content_name(tail);
    } else {
        name
    };
    let name = name
        .strip_prefix("h264-")
        .or_else(|| name.strip_prefix("copy-"))
        .unwrap_or(name);
    cached_content_name(name)
}
fn cached_content_name(name: &str) -> bool {
    if let Some((id, slot)) = name.split_once("-a") {
        return digest_name(id)
            && slot
                .parse::<u8>()
                .is_ok_and(|n| n < 64 && slot == n.to_string());
    }
    digest_name(name)
}

pub(crate) fn tag(id: &str, audio: Option<u8>, profile: Profile, file: &File) -> Result<String> {
    let meta = file.metadata()?;
    let id = rendition(id, audio, profile);
    Ok(format!(
        "mkv-mp4-v1-{id}-{}-{}",
        meta.len(),
        modified_ns(&meta)?
    ))
}

fn digest_name(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

// Only this service's dedicated directory and its own filenames participate in eviction.
fn make_room(
    root: &Path,
    capacity: u64,
    reserve: u64,
    open_files: &OpenFiles,
    allow_smaller: bool,
) -> Result<(tempfile::NamedTempFile, u64)> {
    let available = free_space(root, capacity, reserve, open_files, allow_smaller)?;
    let stage = tempfile::Builder::new()
        .prefix(".reader-mkv-")
        .suffix(".part")
        .tempfile_in(root)?;
    Ok((stage, available))
}

fn free_space(
    root: &Path,
    capacity: u64,
    reserve: u64,
    open_files: &OpenFiles,
    allow_smaller: bool,
) -> Result<u64> {
    fs::create_dir_all(root)?;
    let mut entries = Vec::new();
    let mut total = 0_u64;
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(".reader-mkv-") && name.ends_with(".part") {
            fs::remove_file(entry.path())?;
        } else if name.strip_suffix(".mp4").is_some_and(cached_name) {
            let meta = entry.metadata()?;
            total = total.saturating_add(meta.len());
            entries.push((meta.modified()?, entry.path(), meta.len()));
        }
    }
    entries.sort_unstable();
    for (_, file, size) in entries {
        if total <= capacity - reserve {
            break;
        }
        if open_files.evict(&file)? {
            total -= size;
        }
    }
    if (reserve > 0 && total >= capacity) || (!allow_smaller && total > capacity - reserve) {
        return Err(Error(
            StatusCode::INSUFFICIENT_STORAGE,
            "其他播放请求正在读取缓存，请稍后重试或提高视频缓存配额".into(),
        ));
    }
    Ok(capacity.saturating_sub(total))
}

// The helper writes a seekable MP4 with a finalized movie index. Check box boundaries
// without reading the media payload, including the 64-bit size form used for large movies.
fn complete_mp4(file: &mut File) -> Result<bool> {
    let size = file.metadata()?.len();
    let mut at = 0;
    let mut media = false;
    for _ in 0..16 {
        if size.saturating_sub(at) < 8 {
            return Ok(false);
        }
        file.seek(SeekFrom::Start(at))?;
        let mut header = [0; 8];
        file.read_exact(&mut header)?;
        if at == 0 && &header[4..] != b"ftyp" {
            return Ok(false);
        }
        let mut bytes = u32::from_be_bytes(header[..4].try_into().unwrap()) as u64;
        if bytes == 1 {
            if size - at < 16 {
                return Ok(false);
            }
            let mut extended = [0; 8];
            file.read_exact(&mut extended)?;
            bytes = u64::from_be_bytes(extended);
            if bytes < 16 {
                return Ok(false);
            }
        }
        if bytes < 8 || bytes > size - at {
            return Ok(false);
        }
        at += bytes;
        media |= &header[4..] == b"mdat" && bytes > 8;
        if &header[4..] == b"moov" {
            return Ok(media && bytes > 8 && at == size);
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eviction_waits_for_the_last_range_reader() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(format!("{}.mp4", "a".repeat(64)));
        fs::write(
            &path,
            b"\x00\x00\x00\x0cftypisom\x00\x00\x00\x09mdatx\x00\x00\x00\x09moovx",
        )
        .unwrap();
        let open = OpenFiles::default();
        let first = open.open(&path).map_err(|e| e.1).unwrap().unwrap();
        let second = open.open(&path).map_err(|e| e.1).unwrap().unwrap();
        drop(first);
        assert!(matches!(
            make_room(dir.path(), 40, 32, &open, false),
            Err(Error(StatusCode::INSUFFICIENT_STORAGE, _))
        ));
        assert!(path.exists());
        drop(second);
        let _stage = make_room(dir.path(), 40, 32, &open, false)
            .map_err(|e| e.1)
            .unwrap();
        assert!(!path.exists());
    }
}
