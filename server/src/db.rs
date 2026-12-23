use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use serde_json::json;
use std::{
    env,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;

pub struct Error(pub StatusCode, pub String);
pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn bad(s: impl Into<String>) -> Self {
        Self(StatusCode::BAD_REQUEST, s.into())
    }
    pub fn conflict(s: &str) -> Self {
        Self(StatusCode::CONFLICT, s.into())
    }
    pub fn internal(e: impl std::fmt::Display) -> Self {
        eprintln!("Reader RS: {e}");
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "服务操作失败，请检查服务日志和挂载目录。".into(),
        )
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":{"message": self.1}}))).into_response()
    }
}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        if e.sqlite_error_code() == Some(rusqlite::ErrorCode::DiskFull) {
            return std::io::Error::from(std::io::ErrorKind::StorageFull).into();
        }
        Self::internal(e)
    }
}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        if e.kind() == std::io::ErrorKind::StorageFull
            || e.kind() == std::io::ErrorKind::QuotaExceeded
        {
            return Self(
                StatusCode::INSUFFICIENT_STORAGE,
                "存储空间不足，请腾出空间后从已确认位置继续。".into(),
            );
        }
        if e.kind() == std::io::ErrorKind::ReadOnlyFilesystem {
            return Self(StatusCode::FORBIDDEN, "当前存储目录为只读挂载。".into());
        }
        Self::internal(e)
    }
}

#[derive(Clone)]
pub struct Store {
    pub background_jobs: tokio_util::task::TaskTracker,
    db: PathBuf,
    pub(crate) backups: Arc<crate::backup::Manager>,
    pub books: PathBuf,
    pub videos: PathBuf,
    pub audiobooks: Option<PathBuf>,
    pub music: Option<PathBuf>,
    pub audio_scan: Arc<Semaphore>,
    pub video_scan: Arc<crate::video_scan::Scanner>,
    pub video_catalog: Arc<Semaphore>,
    pub(crate) matroska_tracks: Arc<crate::matroska_tracks::Cache>,
    pub(crate) video_remux: Arc<crate::video_remux::Cache>,
    pub upload_chunks: Arc<Semaphore>,
    pub(crate) narration: Arc<crate::narration::Grants>,
    pub speech: Option<Arc<crate::speech::Speech>>,
    pub cover_work: Arc<Semaphore>,
    pub(crate) video_frames: Arc<tokio::sync::Mutex<crate::video_poster::Frames>>,
    pub(crate) embedded_art: Arc<crate::media_art::Cache>,
    pub(crate) ai_chapters: Arc<crate::reading_ai::chapter::Plans>,
    pub(crate) ai_requests: Arc<Semaphore>,
    pub(crate) nas: Arc<crate::openlist::Network>,
    pub(crate) opds_transfers: Arc<Semaphore>,
    pub(crate) opds_input: Arc<crate::opds_input::Input>,
    pub(crate) opds_public_url: Option<String>,
    pub comic_reads: Arc<Semaphore>,
    pub(crate) comic_previews: Arc<Semaphore>,
    pub pdf: Arc<crate::pdf::Originals>,
    pub(crate) pdf_previews: Arc<tokio::sync::Mutex<crate::pdf::Previews>>,
    pub editions: Arc<crate::edition::Editions>,
    pub ingest: Arc<Semaphore>,
    pub passwords: Arc<Semaphore>,
    pub searches: Arc<Semaphore>,
    pub txt_layout_work: Arc<Semaphore>,
    pub attempts: Arc<Mutex<Vec<Instant>>>,
    pub(crate) signup_attempts: Arc<Mutex<Vec<Instant>>>,
}
pub(crate) fn desktop_volume() -> Result<()> {
    if let Some(marker) = env::var_os("FAMILY_VOLUME_MARKER") {
        let expected = env::var("FAMILY_DESKTOP_INSTANCE").unwrap_or_default();
        if expected.is_empty() || std::fs::read_to_string(marker).ok().as_deref() != Some(&expected)
        {
            return Err(Error(
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                "家庭内容盘未连接，请接回原盘后再操作".into(),
            ));
        }
    }
    Ok(())
}

impl Store {
    pub fn configured() -> Result<Self> {
        desktop_volume()?;
        fn dir(key: &str, default: &str) -> PathBuf {
            env::var_os(key)
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(default))
        }
        Self::open_dirs(
            &dir("DATA_DIR", ".runtime/data"),
            &dir("BOOKS_DIR", ".runtime/books"),
            &dir("VIDEOS_DIR", ".runtime/videos"),
            env::var_os("AUDIOBOOKS_DIR")
                .map(PathBuf::from)
                .or_else(|| {
                    env::var_os("DATA_DIR")
                        .is_none()
                        .then(|| PathBuf::from(".runtime/audiobooks"))
                })
                .as_deref(),
            env::var_os("MUSIC_DIR").map(PathBuf::from).as_deref(),
        )
    }
    pub fn open(data: &Path, books: &Path) -> Result<Self> {
        Self::open_dirs(data, books, &data.with_file_name("videos"), None, None)
    }
    fn open_dirs(
        data: &Path,
        books: &Path,
        videos: &Path,
        audio: Option<&Path>,
        music: Option<&Path>,
    ) -> Result<Self> {
        std::fs::create_dir_all(data)?;
        std::fs::create_dir_all(books)?;
        std::fs::create_dir_all(videos)?;
        let books = books.canonicalize()?;
        let data = data.canonicalize()?;
        let videos = videos.canonicalize()?;
        for (a, b) in [(&books, &data), (&videos, &data), (&videos, &books)] {
            if a.starts_with(b) || b.starts_with(a) {
                return Err(Error::bad("数据、小说和视频目录需要分别挂载"));
            }
        }
        let audiobooks = audio
            .map(|path| -> Result<PathBuf> {
                std::fs::create_dir_all(path)?;
                let path = path.canonicalize()?;
                if [&books, &data, &videos]
                    .iter()
                    .any(|other| path.starts_with(other) || other.starts_with(&path))
                {
                    return Err(Error::bad("有声书需要独立挂载目录"));
                }
                Ok(path)
            })
            .transpose()?;
        let music = music
            .map(|dir| -> Result<PathBuf> {
                let path = dir
                    .canonicalize()
                    .map_err(|_| Error::bad("MUSIC_DIR 需要指向已挂载的音乐目录"))?;
                if !path.is_dir()
                    || [&books, &data, &videos]
                        .into_iter()
                        .chain(audiobooks.iter())
                        .any(|other| path.starts_with(other) || other.starts_with(&path))
                {
                    return Err(Error::bad("音乐需要独立挂载目录"));
                }
                Ok(path)
            })
            .transpose()?;
        let state = Self {
            background_jobs: tokio_util::task::TaskTracker::new(),
            audiobooks,
            music,
            audio_scan: Arc::new(Semaphore::new(1)),
            backups: Arc::new(crate::backup::Manager::new(&data)),
            db: data.join("reader.sqlite3"),
            books,
            videos,
            video_scan: Default::default(),
            video_catalog: Arc::new(Semaphore::new(1)),
            matroska_tracks: Default::default(),
            video_remux: Arc::new(crate::video_remux::Cache::configured(&data)?),
            upload_chunks: Arc::new(Semaphore::new(2)),
            narration: Default::default(),
            speech: crate::speech::Speech::configured()?.map(Arc::new),
            editions: Default::default(),
            pdf: Default::default(),
            pdf_previews: Default::default(),
            cover_work: Arc::new(Semaphore::new(2)),
            video_frames: Arc::default(),
            embedded_art: Arc::default(),
            opds_transfers: Arc::new(Semaphore::new(2)),
            ai_chapters: Arc::new(Default::default()),
            ai_requests: Arc::new(Semaphore::new(2)),
            nas: Arc::new(crate::openlist::Network::new()?),
            opds_input: Arc::new(crate::opds_input::Input::new()?),
            opds_public_url: crate::opds::public_url(env::var("OPDS_PUBLIC_URL").ok())?,
            comic_reads: Arc::new(Semaphore::new(4)),
            comic_previews: Arc::new(Semaphore::new(2)),
            ingest: Arc::new(Semaphore::new(1)),
            passwords: Arc::new(Semaphore::new(2)),
            txt_layout_work: Arc::new(Semaphore::new(2)),
            searches: Arc::new(Semaphore::new(2)),
            attempts: Default::default(),
            signup_attempts: Default::default(),
        };
        let mut db = state.connect(OpenFlags::default())?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        const MIGRATIONS: &[&str] = &[
            include_str!("schema.sql"),
            include_str!("progress_history.sql"),
            include_str!("anchors.sql"),
            include_str!("video.sql"),
            include_str!("video_upload.sql"),
            include_str!("sources.sql"),
            include_str!("online_video.sql"),
            include_str!("annotations.sql"),
            include_str!("offline.sql"),
            include_str!("pdf.sql"),
            include_str!("comic.sql"),
            include_str!("book_upload.sql"),
            include_str!("library_shelf.sql"),
            include_str!("reading_status.sql"),
            include_str!("metadata.sql"),
            include_str!("covers.sql"),
            include_str!("txt_layout.sql"),
            include_str!("corrections.sql"),
            include_str!("epub_layouts.sql"),
            include_str!("kindle.sql"),
            include_str!("audiobooks.sql"),
            include_str!("chapter_extensions.sql"),
            include_str!("source_switches.sql"),
            include_str!("video_subtitles.sql"),
            include_str!("media_settings.sql"),
            include_str!("video_audio.sql"),
            include_str!("watch_history.sql"),
            include_str!("music.sql"),
            include_str!("audio_recovery.sql"),
            include_str!("audio_rates.sql"),
            include_str!("opds.sql"),
            include_str!("opds_input.sql"),
            include_str!("registration.sql"),
            include_str!("video_metadata.sql"),
            include_str!("video_recognition.sql"),
            include_str!("video_rules.sql"),
            include_str!("named_seasons.sql"),
            include_str!("video_filename.sql"),
            include_str!("activity.sql"),
            include_str!("notebook.sql"),
            include_str!("audio_upload.sql"),
            include_str!("music_lists.sql"),
            include_str!("upload_directory.sql"),
            include_str!("originals.sql"),
            include_str!("book_replacements.sql"),
            include_str!("video_profiles.sql"),
            include_str!("video_versions.sql"),
            include_str!("missing_media.sql"),
            include_str!("track_metadata.sql"),
            include_str!("comic_groups.sql"),
            include_str!("video_picture.sql"),
            include_str!("video_ass.sql"),
            include_str!("openlist.sql"),
            include_str!("nas_works.sql"),
            include_str!("nas_sidecars.sql"),
            include_str!("nas_listening.sql"),
            include_str!("reading_ai.sql"),
            include_str!("chapter_summary.sql"),
            include_str!("publication_navigation.sql"),
            include_str!("media_classification.sql"),
            include_str!("audio_pair_decisions.sql"),
            include_str!("comic_positions.sql"),
            include_str!("video_posters.sql"),
            include_str!("resume_time.sql"),
            include_str!("reading_presets.sql"),
            include_str!("home_layout.sql"),
            include_str!("comic_jackets.sql"),
            include_str!("file_organizer.sql"),
            include_str!("listening_runs.sql"),
            include_str!("personal_comics.sql"),
            include_str!("reading_runs.sql"),
            include_str!("reading_lists.sql"),
            include_str!("organizer_covers.sql"),
        ];
        if !(0..=MIGRATIONS.len() as i64).contains(&version) {
            return Err(Error::bad("数据库版本与服务不兼容，请核对备份与服务版本"));
        }
        if version as usize == MIGRATIONS.len() {
            // An IMMEDIATE transaction can begin even when SQLite cannot write the
            // database or its rollback journal. Dirty page one, then discard the change.
            tx.pragma_update(None, "user_version", version + 1)
                .map_err(|err| {
                    Error::internal(format!(
                        "数据库写入检查失败，请核对数据目录、库文件和容器 UID/GID：{err}"
                    ))
                })?;
            tx.rollback()?;
        } else {
            for (index, migration) in MIGRATIONS.iter().enumerate().skip(version as usize) {
                tx.execute_batch(migration)?;
                let applied: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
                if applied != (index + 1) as i64 {
                    return Err(Error::internal(format!(
                        "迁移步骤 {} 完成后数据库版本为 {applied}",
                        index + 1
                    )));
                }
                if index + 1 == 54 {
                    crate::openlist::organize::migrate(&tx)?;
                }
                if index + 1 == 36 && version < 35 {
                    tx.execute(
                        "INSERT INTO video_first_recognition SELECT id FROM videos",
                        [],
                    )?;
                }
                if index + 1 == 14 {
                    crate::reading_status::measure_existing(&tx)?;
                }
            }
            tx.commit()?;
        }
        crate::originals::recover(&mut db, &state)?;
        crate::book_upload::recover(&mut db, &state.books)?;
        Ok(state)
    }
    fn connect(&self, flags: OpenFlags) -> Result<Connection> {
        let db = Connection::open_with_flags(&self.db, flags)?;
        db.busy_timeout(Duration::from_secs(8))?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;")?;
        Ok(db)
    }
    pub async fn work<F, T>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&mut Connection) -> Result<T> + Send + 'static,
        T: Send + 'static,
    {
        let store = self.clone();
        tokio::task::spawn_blocking(move || {
            let flags = OpenFlags::default() & !OpenFlags::SQLITE_OPEN_CREATE;
            f(&mut store.connect(flags)?)
        })
        .await
        .map_err(Error::internal)?
    }
}
