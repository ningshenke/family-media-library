use crate::video_remux::Profile;
use crate::{
    auth::digest,
    db::{Error, Result, Store},
    video_scan::modified_ns,
};
use axum::{
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::Response,
};
use futures_util::StreamExt;
use rusqlite::OptionalExtension;
use std::{fs::File, io::SeekFrom};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

#[derive(Debug, PartialEq)]
pub(crate) enum Slice {
    Full,
    Partial(u64, u64),
    Unsatisfiable,
}
pub(crate) fn range(value: &str, size: u64) -> Slice {
    let Some((unit, spec)) = value.split_once('=') else {
        return Slice::Full;
    };
    if !unit.eq_ignore_ascii_case("bytes") || spec.contains(',') {
        return Slice::Full;
    }
    let Some((a, b)) = spec.trim().split_once('-') else {
        return Slice::Full;
    };
    fn number(s: &str) -> Option<u64> {
        if s.is_empty() || !s.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        Some(s.bytes().fold(0_u64, |value, digit| {
            value
                .saturating_mul(10)
                .saturating_add(u64::from(digit - b'0'))
        }))
    }
    if a.is_empty() {
        return match number(b) {
            None => Slice::Full,
            Some(0) => Slice::Unsatisfiable,
            Some(n) => Slice::Partial(size.saturating_sub(n), size - 1),
        };
    }
    let Some(start) = number(a) else {
        return Slice::Full;
    };
    let end = if b.is_empty() {
        size - 1
    } else if let Some(n) = number(b) {
        n
    } else {
        return Slice::Full;
    };
    if start >= size || start > end {
        Slice::Unsatisfiable
    } else {
        Slice::Partial(start, end.min(size - 1))
    }
}
pub(crate) struct Original {
    pub file: File,
    pub mime: String,
    pub size: u64,
    stamp: i64,
}

impl Original {
    pub fn staged(file: File, mime: String, size: u64) -> Result<Self> {
        let metadata = file.metadata()?;
        if metadata.len() != size {
            return Err(Error::conflict("家庭存储影片传输不完整"));
        }
        Ok(Self {
            file,
            mime,
            size,
            stamp: modified_ns(&metadata)?,
        })
    }

    pub fn check_metadata(&self) -> Result<()> {
        let current = self.file.metadata()?;
        if current.len() != self.size || modified_ns(&current)? != self.stamp {
            return Err(Error::conflict("视频文件已变化，请管理员重新扫描"));
        }
        Ok(())
    }
}

pub(crate) fn original(
    db: &rusqlite::Connection,
    root: &std::path::Path,
    id: &str,
) -> Result<Original> {
    let (mime, size): (String, i64) = db
        .query_row("SELECT mime,size FROM videos WHERE id=?", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?
        .ok_or_else(|| Error(StatusCode::NOT_FOUND, "未找到影片".into()))?;
    let size = u64::try_from(size).map_err(Error::internal)?;
    let mut query =
        db.prepare("SELECT path,mtime_ns FROM video_files WHERE video=? ORDER BY path")?;
    let paths = query.query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
    for path in paths {
        let (relative, stamp) = path?;
        let Ok(real) = root.join(relative).canonicalize() else {
            continue;
        };
        if !real.starts_with(root) {
            continue;
        }
        let Ok(file) = File::open(real) else {
            continue;
        };
        let meta = file.metadata()?;
        if meta.is_file() && meta.len() == size && modified_ns(&meta)? == stamp {
            return Ok(Original {
                file,
                mime,
                size,
                stamp,
            });
        }
    }
    Err(Error::conflict(
        "视频文件发生变化或暂不可用，请管理员重新扫描",
    ))
}

fn denied() -> Error {
    Error(
        StatusCode::UNAUTHORIZED,
        "播放授权已结束，请重新打开视频".into(),
    )
}

pub(crate) fn authorized_video(db: &rusqlite::Connection, key: &str) -> Result<String> {
    Ok(authorized_rendition(db, key)?.0)
}

fn authorized_rendition(
    db: &rusqlite::Connection,
    key: &str,
) -> Result<(String, Option<u8>, Profile)> {
    let (video, audio, profile, picture, styled) = db
        .query_row(
            "SELECT t.video,a.stream,p.profile,b.stream,ass.track FROM video_tickets t
        LEFT JOIN video_ass_tickets ass ON ass.ticket=t.digest
        LEFT JOIN video_picture_tickets b ON b.ticket=t.digest
        LEFT JOIN video_playback_profiles p ON p.ticket=t.digest
        LEFT JOIN video_audio_tickets a ON t.digest=a.ticket
        JOIN sessions s ON s.digest=t.session_digest JOIN videos v ON v.id=t.video
        WHERE t.digest=? AND t.expires>unixepoch() AND s.expires>unixepoch()",
            [key],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get::<_, Option<u8>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(denied)?;
    let profile = if let Some(track) = styled {
        let profile = Profile::ass(&video, &track)?;
        if matches!(profile, Profile::Ass(_)) {
            crate::media_settings::require_subtitles(db)?;
        }
        profile
    } else if let Some(slot) = picture {
        crate::media_settings::require_subtitles(db)?;
        Profile::Picture(slot)
    } else {
        Profile::stored(profile)?
    };
    Ok((video, audio, profile))
}

pub async fn stream(
    State(store): State<Store>,
    Path(ticket): Path<String>,
    method: Method,
    headers: HeaderMap,
) -> Result<Response> {
    if ticket.len() != 64 {
        return Err(denied());
    }
    let key = digest(ticket.as_bytes());
    let first_key = key.clone();
    let root = store.videos.clone();
    let (id, audio, profile, source) = store
        .work(move |db| {
            let (id, audio, profile) = authorized_rendition(db, &first_key)?;
            let source = original(db, &root, &id)?;
            Ok((id, audio, profile, source))
        })
        .await?;
    if !crate::video_remux::needs_mp4(&source.mime) && profile == Profile::Remux {
        return serve_file(
            source.file,
            &id,
            &source.mime,
            source.size,
            None,
            method,
            &headers,
        )
        .await;
    }
    let prepared = if let Some(cached) = store.video_remux.lookup(&id, audio, profile).await? {
        cached
    } else {
        let script = if let Profile::AssFile(hash) = profile {
            let root = store.videos.clone();
            let auth = key.clone();
            let expected = id.clone();
            Some(
                store
                    .work(move |db| {
                        if authorized_video(db, &auth)? != expected {
                            return Err(denied());
                        }
                        crate::video_subtitle::file_script(db, &root, &expected, &hex::encode(hash))
                    })
                    .await?,
            )
        } else {
            None
        };
        store
            .video_remux
            .prepare(&id, &source, audio, profile, script.as_deref())
            .await?
    };
    let file = prepared.file;
    // Preparing a cold or evicted rendition can take time. Recheck the session and
    // the current source path before sending even a cached byte.
    let root = store.videos.clone();
    store
        .work(move |db| {
            let current = authorized_video(db, &key)?;
            original(db, &root, &current).map(|_| ())
        })
        .await?;
    let size = file.metadata()?.len();
    let tag = crate::video_remux::tag(&id, audio, profile, &file)?;
    serve_file(
        file,
        &tag,
        "video/mp4",
        size,
        Some(prepared.lease),
        method,
        &headers,
    )
    .await
}

pub(crate) async fn serve_file(
    file: File,
    id: &str,
    mime: &str,
    size: u64,
    lease: Option<std::sync::Arc<dyn Send + Sync>>,
    method: Method,
    headers: &HeaderMap,
) -> Result<Response> {
    let etag = format!("\"{id}\"");
    let conditional = headers
        .get(header::IF_RANGE)
        .is_none_or(|v| v.as_bytes() == etag.as_bytes());
    let slice = if method == Method::GET && conditional {
        headers
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .map_or(Slice::Full, |v| range(v, size))
    } else {
        Slice::Full
    };
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ETAG, etag);
    let (start, length) = match slice {
        Slice::Full => (0, size),
        Slice::Unsatisfiable => {
            return response
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .header(header::CONTENT_LENGTH, 0)
                .body(Body::empty())
                .map_err(Error::internal);
        }
        Slice::Partial(start, end) => {
            response = response
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
            (start, end - start + 1)
        }
    };
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        let mut file = tokio::fs::File::from_std(file);
        file.seek(SeekFrom::Start(start)).await?;
        Body::from_stream(
            ReaderStream::with_capacity(file.take(length), 64 * 1024).map(move |chunk| {
                let _hold = &lease;
                chunk
            }),
        )
    };
    response
        .header(header::CONTENT_LENGTH, length)
        .body(body)
        .map_err(Error::internal)
}
