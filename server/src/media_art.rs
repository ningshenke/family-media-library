//! Read only explicitly named images next to indexed, unchanged local media.
//! Only a bounded, re-encoded thumbnail leaves the server (no EXIF or source path).
use crate::{
    auth::{session, user},
    covers,
    db::{Error, Result, Store, desktop_volume},
    video_scan::modified_ns,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::json;
use std::{fs, io::Read, path::Path as FsPath};

const LIMIT: u64 = 8 * 1024 * 1024;
type Still = (&'static str, Vec<u8>);

fn sidecar(file: &FsPath) -> Option<Still> {
    let info = file.symlink_metadata().ok()?;
    if !info.is_file() || info.len() > LIMIT || file.canonicalize().ok()? != file {
        return None;
    }
    let handle = fs::File::open(file).ok()?;
    if !handle.metadata().ok()?.is_file() {
        return None;
    }
    let mut data = Vec::new();
    handle.take(LIMIT + 1).read_to_end(&mut data).ok()?;
    covers::thumbnail(data).ok()
}

fn poster(root: &FsPath, relative: &str, size: u64, stamp: i64, audio: bool) -> Option<Still> {
    let file = root.join(relative);
    let info = file.symlink_metadata().ok()?;
    if !info.is_file()
        || info.len() != size
        || modified_ns(&info).ok()? != stamp
        || !file.starts_with(root)
        || file.canonicalize().ok()? != file
    {
        return None;
    }
    let parent = file.parent()?;
    let stem = file.file_stem()?.to_str()?;
    let mut names = if audio {
        vec![format!("{stem}.cover"), format!("{stem}-cover")]
    } else {
        vec![format!("{stem}-poster"), format!("{stem}.poster")]
    };
    // The shared root may contain unrelated titles and personal pictures.
    if parent != root {
        if audio {
            names.extend(["cover".to_string(), "folder".to_string()]);
        } else {
            names.extend(["poster".to_string(), "cover".to_string()]);
        }
    }
    for name in names {
        for ext in ["jpg", "jpeg", "png", "webp"] {
            if let Some(still) = sidecar(&parent.join(format!("{name}.{ext}"))) {
                return Some(still);
            }
        }
    }
    None
}

// Playback grants authorize a single file or the current queue. Do not fall
// back to a different track in the same album, even when the album has art.
fn player_jpeg(source: crate::audio_guide::Source) -> Option<String> {
    let relative = source.path.strip_prefix(&source.root).ok()?.to_str()?;
    let (_, data) = poster(&source.root, relative, source.size, source.stamp, true)?;
    let image = image::load_from_memory(&data).ok()?;
    let mut encoded = Vec::new();
    // Bound both the Android media-session payload and the optional offline copy.
    for (edge, quality) in [(440, 86), (320, 74)] {
        encoded.clear();
        let frame = if image.width() > edge || image.height() > edge {
            image.thumbnail(edge, edge).into_rgb8()
        } else {
            image.to_rgb8()
        };
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut encoded, quality)
            .encode_image(&frame)
            .ok()?;
        if encoded.len() <= 96 * 1024 {
            return Some(STANDARD.encode(&encoded));
        }
    }
    None
}

pub(crate) async fn playing(store: Store, source: crate::audio_guide::Source) -> Result<Response> {
    let etag = format!("\"{}\"", source.id);
    let permit = store
        .cover_work
        .acquire_owned()
        .await
        .map_err(Error::internal)?;
    let art = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        desktop_volume()?;
        Ok::<_, Error>(player_jpeg(source))
    })
    .await
    .map_err(Error::internal)??;
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(json!({"etag":etag,"art":art})),
    )
        .into_response())
}

pub async fn video(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    get(store, id, headers, false).await
}

pub async fn audio(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    get(store, id, headers, true).await
}

async fn get(store: Store, id: String, headers: HeaderMap, audio: bool) -> Result<Response> {
    let key = session(&headers)?;
    let locations = store
        .work(move |db| {
            user(db, &key)?;
            let mut query = db.prepare(if audio {
                "SELECT c.path,c.size,c.mtime_ns,c.is_music FROM audio_chapters c
                 WHERE c.book=? AND c.available AND NOT EXISTS(SELECT 1 FROM archived_media a
                 WHERE a.kind=CASE WHEN c.is_music THEN 'music' ELSE 'audiobooks' END AND a.item=c.id)
                 ORDER BY c.ordinal,c.id LIMIT 4"
            } else {
                "SELECT f.path,v.size,f.mtime_ns,0 FROM video_files f JOIN videos v ON v.id=f.video
             WHERE f.video=? AND NOT EXISTS(SELECT 1 FROM archived_media a
             WHERE a.kind='videos' AND a.item=f.video) ORDER BY f.path LIMIT 4"
            })?;
            let rows = query.query_map([id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, bool>(3)?,
                ))
            })?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .await?;
    let permit = store
        .cover_work
        .acquire_owned()
        .await
        .map_err(Error::internal)?;
    let still = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        desktop_volume()?;
        Ok::<_, Error>(
            locations
                .into_iter()
                .find_map(|(path, size, stamp, music)| {
                    let root = if !audio {
                        &store.videos
                    } else if music {
                        store.music.as_ref()?
                    } else {
                        store.audiobooks.as_ref()?
                    };
                    poster(root, &path, size.try_into().ok()?, stamp, audio)
                }),
        )
    })
    .await
    .map_err(Error::internal)??;
    let private = [(header::CACHE_CONTROL, "private, no-store")];
    Ok(match still {
        Some((mime, data)) => (private, [(header::CONTENT_TYPE, mime)], data).into_response(),
        None => (StatusCode::NO_CONTENT, private).into_response(),
    })
}
