use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
    subtitle_text::{self, MAX_BYTES},
    video_scan::Scanned,
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path as ApiPath, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, io::Read, path::Path};

fn read_sidecar(root: &Path, relative: &Path) -> Result<Vec<u8>> {
    let path = root.join(relative);
    if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file())
        || !path.canonicalize().is_ok_and(|p| p.starts_with(root))
    {
        return Err(Error::conflict("字幕文件已移除或移动，请重新扫描视频目录"));
    }
    let file = fs::File::open(path)?;
    if file.metadata()?.len() > MAX_BYTES as u64 {
        return Err(Error::bad("每条字幕最多 4 MiB"));
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BYTES {
        return Err(Error::bad("每条字幕最多 4 MiB"));
    }
    Ok(bytes)
}

pub struct Sidecar {
    video: String,
    path: String,
    track: String,
    label: String,
}

impl Sidecar {
    pub fn index(&self, db: &Connection) -> Result<()> {
        db.prepare_cached(
            "INSERT INTO video_subtitle_files(video,path,track,label) VALUES(?,?,?,?)",
        )?
        .execute(params![self.video, self.path, self.track, self.label])?;
        Ok(())
    }
}

// Use the longest matching movie stem in this directory. Remain unassigned if
// two distinct local movies have the same stem; an administrator can attach explicitly.
pub struct MovieNames<'a>(HashMap<(std::path::PathBuf, String), Option<&'a str>>);
impl<'a> MovieNames<'a> {
    pub fn new(movies: &'a [Scanned]) -> Self {
        let mut names = HashMap::new();
        for movie in movies {
            let path = Path::new(&movie.path);
            let key = (
                path.parent().unwrap_or(Path::new("")).to_owned(),
                movie.title.to_lowercase(),
            );
            names
                .entry(key)
                .and_modify(|id| {
                    if *id != Some(movie.id.as_str()) {
                        *id = None;
                    }
                })
                .or_insert(Some(movie.id.as_str()));
        }
        Self(names)
    }

    pub fn inspect(&self, root: &Path, name: &str) -> Result<Option<Sidecar>> {
        let path = Path::new(name);
        let parent = path.parent().unwrap_or(Path::new("")).to_owned();
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let mut prefix = stem;
        loop {
            if let Some(id) = self.0.get(&(parent.clone(), prefix.to_lowercase())) {
                let Some(video) = id else {
                    return Ok(None);
                };
                let format = subtitle_text::format(path)
                    .ok_or_else(|| Error::bad("请选择 SRT、VTT、ASS 或 SSA 字幕"))?;
                let bytes = read_sidecar(root, path)?;
                subtitle_text::normalize(&bytes, format)?;
                let variant = stem[prefix.len()..].trim_start_matches('.');
                let label = if variant.is_empty() {
                    format.to_owned()
                } else {
                    format!("{variant} ({format})")
                };
                return Ok(Some(Sidecar {
                    video: (*video).into(),
                    path: name.into(),
                    track: digest(&bytes),
                    label,
                }));
            }
            let Some((shorter, _)) = prefix.rsplit_once('.') else {
                return Ok(None);
            };
            prefix = shorter;
        }
    }
}

pub(crate) fn retained_files(db: &Connection, root: &Path) -> Result<()> {
    let mut query=db.prepare("SELECT video,path,track,label FROM original_sidecars s WHERE EXISTS(SELECT 1 FROM video_files f WHERE f.video=s.video) AND NOT EXISTS(SELECT 1 FROM video_subtitle_files f WHERE f.video=s.video AND f.path=s.path)")?;
    let rows = query.query_map([], |r| {
        Ok(Sidecar {
            video: r.get(0)?,
            path: r.get(1)?,
            track: r.get(2)?,
            label: r.get(3)?,
        })
    })?;
    for row in rows {
        let sidecar = row?;
        if read_sidecar(root, Path::new(&sidecar.path))
            .is_ok_and(|bytes| digest(&bytes) == sidecar.track)
        {
            sidecar.index(db)?;
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct Track {
    pub id: String,
    pub label: String,
    pub uploaded: bool,
    pub picture: bool,
    pub styled: bool,
    #[serde(skip)]
    pub timed_text: bool,
}

#[derive(Serialize)]
pub struct Catalog {
    tracks: Vec<Track>,
    selected: Option<String>,
    revision: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<String>,
    #[serde(rename = "styledAvailable")]
    styled_available: bool,
}

fn list(db: &Connection, uid: i64, video: &str) -> Result<Catalog> {
    let mut q = db.prepare(
        "SELECT track, MIN(label), MAX(uploaded), MAX(styled) FROM (
        SELECT track, label, 1 AS uploaded, lower(substr(label,-4)) IN ('.ass','.ssa') AS styled FROM video_subtitle_uploads WHERE video=?1
        UNION ALL SELECT track,label,0,lower(substr(path,-4)) IN ('.ass','.ssa') FROM video_subtitle_files WHERE video=?1
    ) GROUP BY track ORDER BY MIN(label),track",
    )?;
    let tracks = q
        .query_map([video], |r| {
            Ok(Track {
                id: r.get(0)?,
                label: r.get(1)?,
                uploaded: r.get(2)?,
                picture: false,
                styled: r.get(3)?,
                timed_text: false,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let (selected, revision): (Option<String>, i64) = db
        .query_row(
            "SELECT track,revision FROM video_subtitle_choices WHERE user_id=? AND video=?",
            params![uid, video],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or_default();
    Ok(Catalog {
        tracks,
        selected,
        revision,
        warning: None,
        styled_available: crate::video_worker::STYLED,
    })
}

async fn embedded_source(
    store: &Store,
    key: &str,
    video: &str,
) -> Result<Option<crate::video_stream::Original>> {
    if !crate::matroska_tracks::supported() {
        return Ok(None);
    }
    let (root, key, video) = (store.videos.clone(), key.to_owned(), video.to_owned());
    store
        .work(move |db| {
            user(db, &key)?;
            if !crate::media_settings::enabled(db)? {
                return Ok(None);
            }
            let mime: Option<String> = db
                .query_row("SELECT mime FROM videos WHERE id=?", [&video], |r| r.get(0))
                .optional()?;
            if mime
                .as_deref()
                .and_then(crate::video_remux::demuxer)
                .is_some()
            {
                crate::video_stream::original(db, &root, &video).map(Some)
            } else {
                Ok(None)
            }
        })
        .await
}

#[derive(Default, Deserialize)]
pub struct Formats {
    #[serde(default)]
    picture: bool,
    #[serde(default)]
    styled: bool,
}

pub async fn catalog(
    State(store): State<Store>,
    ApiPath(video): ApiPath<String>,
    headers: HeaderMap,
    Query(formats): Query<Formats>,
) -> Result<Json<Catalog>> {
    let key = session(&headers)?;
    let source = embedded_source(&store, &key, &video).await?;
    let mut embedded = Vec::new();
    let mut warning = None;
    if let Some(source) = &source {
        match store.matroska_tracks.tracks(&video, source).await {
            Ok(tracks) => embedded = tracks,
            Err(e) => warning = Some(e.1),
        }
    }
    let root = store.videos.clone();
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            crate::video::available(&tx, &video)?;
            if source.is_some() {
                crate::video_stream::original(&tx, &root, &video)?;
            }
            let mut result = list(&tx, uid, &video)?;
            let styled = formats.styled && crate::video_worker::STYLED;
            result.tracks.retain(|t| styled || !t.styled);
            if styled {
                for track in &mut embedded {
                    if track.styled {
                        track.label = track.label.replace("ASS 文本", "ASS 原排版");
                    }
                }
            } else {
                for track in &mut embedded {
                    track.styled = false;
                }
            }
            if crate::media_settings::enabled(&tx)? {
                result.tracks.extend(
                    embedded
                        .into_iter()
                        .filter(|t| formats.picture || !t.picture),
                );
                result.warning = warning;
            } else if result
                .selected
                .as_deref()
                .is_some_and(|s| s.starts_with("mkv-"))
            {
                result.warning = Some("管理员已关闭内嵌字幕，之前的选择已保留。".into());
            }
            Ok(Json(result))
        })
        .await
}

#[derive(Deserialize)]
pub struct FileName {
    name: String,
}

pub async fn upload(
    State(store): State<Store>,
    ApiPath(video): ApiPath<String>,
    headers: HeaderMap,
    Query(file): Query<FileName>,
    body: Bytes,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            user(db, &key)?.require_admin()?;
            crate::video::available(db, &video)?;
            if file.name.is_empty()
                || file.name.chars().count() > 180
                || file.name.contains(['/', '\\'])
                || file.name.chars().any(char::is_control)
            {
                return Err(Error::bad("字幕文件名无效"));
            }
            let format = subtitle_text::format(Path::new(&file.name))
                .ok_or_else(|| Error::bad("请选择 SRT、VTT、ASS 或 SSA 字幕"))?;
            subtitle_text::normalize(&body, format)?;
            let id = digest(&body);
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            crate::video::available(&tx, &video)?;
            let count: i64 = tx.query_row(
                "SELECT COUNT(*) FROM video_subtitle_uploads WHERE video=? AND track<>?",
                params![video, id],
                |r| r.get(0),
            )?;
            if count >= 32 {
                return Err(Error::bad("一部影片最多可上传 32 条字幕"));
            }
            tx.execute(
                "INSERT INTO video_subtitle_uploads(video,track,label,content) VALUES(?,?,?,?)
             ON CONFLICT(video,track) DO NOTHING",
                params![video, id, file.name, &body[..]],
            )?;
            tx.commit()?;
            Ok(Json(json!({"id":id})))
        })
        .await
}

#[derive(Deserialize)]
pub struct Choice {
    track: Option<String>,
    revision: i64,
}
pub async fn choose(
    State(store): State<Store>,
    ApiPath(video): ApiPath<String>,
    headers: HeaderMap,
    Json(input): Json<Choice>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let embedded = input
        .track
        .as_deref()
        .is_some_and(|id| id.starts_with("mkv-"));
    if embedded {
        let source = embedded_source(&store, &key, &video)
            .await?
            .ok_or_else(|| Error::bad("影片没有可用的内嵌字幕"))?;
        let tracks = store.matroska_tracks.tracks(&video, &source).await?;
        if !tracks.iter().any(|t| Some(&t.id) == input.track.as_ref()) {
            return Err(Error::bad("未找到该影片的内嵌字幕轨道"));
        }
    }
    let root = store.videos.clone();
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            crate::video::available(&tx, &video)?;
            if embedded {
                crate::media_settings::require_subtitles(&tx)?;
                crate::video_stream::original(&tx, &root, &video)?;
            } else if let Some(id) = &input.track {
                let found: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM video_subtitle_uploads WHERE video=?1 AND track=?2
                 UNION ALL SELECT 1 FROM video_subtitle_files WHERE video=?1 AND track=?2)",
                    params![video, id],
                    |r| r.get(0),
                )?;
                if !found {
                    return Err(Error::bad("字幕已不在影片目录中，请重新打开影片"));
                }
            }
            let prior: i64 = tx
                .query_row(
                    "SELECT revision FROM video_subtitle_choices WHERE user_id=? AND video=?",
                    params![uid, video],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(0);
            if prior != input.revision {
                return Err(Error::conflict("另一设备已更改字幕，请重新打开影片"));
            }
            tx.execute(
                "INSERT INTO video_subtitle_choices(user_id,video,track,revision) VALUES(?,?,?,1)
             ON CONFLICT(user_id,video) DO UPDATE SET track=excluded.track,revision=revision+1",
                params![uid, video, input.track],
            )?;
            tx.commit()?;
            Ok(Json(json!({"revision":prior+1})))
        })
        .await
}

fn file_content(
    db: &Connection,
    root: &Path,
    video: &str,
    track: &str,
) -> Result<(&'static str, Vec<u8>)> {
    if let Some((bytes, label)) = db
        .query_row(
            "SELECT content,label FROM video_subtitle_uploads WHERE video=? AND track=?",
            params![video, track],
            |r| Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
    {
        let format = subtitle_text::format(Path::new(&label))
            .ok_or_else(|| Error::bad("无法识别字幕格式"))?;
        return Ok((format, bytes));
    }
    let mut q = db
        .prepare("SELECT path FROM video_subtitle_files WHERE video=? AND track=? ORDER BY path")?;
    let mut matched = false;
    for row in q.query_map(params![video, track], |r| r.get::<_, String>(0))? {
        let path = row?;
        matched = true;
        let path = Path::new(&path);
        if let Ok(bytes) = read_sidecar(root, path)
            && digest(&bytes) == track
            && let Some(format) = subtitle_text::format(path)
        {
            return Ok((format, bytes));
        }
    }
    if matched {
        return Err(Error::conflict("字幕文件已变化，请管理员重新扫描"));
    }
    Err(Error(StatusCode::NOT_FOUND, "未找到这部影片的字幕".into()))
}

pub(crate) fn file_script(
    db: &Connection,
    root: &Path,
    video: &str,
    track: &str,
) -> Result<String> {
    let (format, bytes) = file_content(db, root, video, track)?;
    if format != "ASS" || digest(&bytes) != track {
        return Err(Error::conflict("ASS 原件已变化，请重新扫描或选择字幕"));
    }
    subtitle_text::normalize(&bytes, format)
}

pub(crate) fn styled_file(db: &Connection, video: &str, track: &str) -> Result<Option<String>> {
    Ok(db.query_row("SELECT label FROM (
        SELECT label FROM video_subtitle_uploads WHERE video=?1 AND track=?2 AND lower(substr(label,-4)) IN ('.ass','.ssa')
        UNION ALL SELECT label FROM video_subtitle_files WHERE video=?1 AND track=?2 AND lower(substr(path,-4)) IN ('.ass','.ssa')
    ) LIMIT 1",params![video,track],|r|r.get(0)).optional()?)
}

pub async fn stream(
    State(store): State<Store>,
    ApiPath((ticket, track)): ApiPath<(String, String)>,
) -> Result<impl IntoResponse> {
    let key = digest(ticket.as_bytes());
    let root = store.videos.clone();
    let text = if track.starts_with("mkv-") {
        embedded_text(&store, key, track).await?
    } else {
        Bytes::from(
            store
                .work(move |db| {
                    let video = crate::video_stream::authorized_video(db, &key)?;
                    crate::video_stream::original(db, &root, &video)?;
                    let (format, bytes) = file_content(db, &root, &video, &track)?;
                    if format == "ASS" {
                        return Err(Error::bad("这条字幕需要原排版播放"));
                    }
                    subtitle_text::normalize(&bytes, format)
                })
                .await?,
        )
    };
    Ok((
        [
            (header::CONTENT_TYPE, "text/vtt; charset=utf-8"),
            (header::CACHE_CONTROL, "private, no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        text,
    ))
}

async fn embedded_text(store: &Store, key: String, track: String) -> Result<Bytes> {
    let first_key = key.clone();
    let root = store.videos.clone();
    let (video, source, slot) = store
        .work(move |db| {
            let video = crate::video_stream::authorized_video(db, &first_key)?;
            crate::media_settings::require_subtitles(db)?;
            let missing = || Error(StatusCode::NOT_FOUND, "没有这部影片的内嵌字幕".into());
            let slot = crate::matroska_tracks::index(&video, &track).ok_or_else(missing)?;
            let source = crate::video_stream::original(db, &root, &video)?;
            if crate::video_remux::demuxer(&source.mime).is_none() {
                return Err(missing());
            }
            Ok((video, source, slot))
        })
        .await?;
    let text = store.matroska_tracks.text(&video, &source, slot).await?;
    let root = store.videos.clone();
    store
        .work(move |db| {
            let video = crate::video_stream::authorized_video(db, &key)?;
            crate::media_settings::require_subtitles(db)?;
            crate::video_stream::original(db, &root, &video)?;
            Ok(text)
        })
        .await
}

pub async fn remove(
    State(store): State<Store>,
    ApiPath((video, track)): ApiPath<(String, String)>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            crate::video::available(&tx, &video)?;
            let removed = tx.execute(
                "DELETE FROM video_subtitle_uploads WHERE video=? AND track=?",
                params![video, track],
            )?;
            tx.execute("DELETE FROM video_tickets WHERE video=?1 AND digest IN (SELECT ticket FROM video_ass_tickets WHERE track=?2)",params![video,track])?;
            if removed == 0 {
                return Err(Error(StatusCode::NOT_FOUND, "找不到这条上传字幕".into()));
            }
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
