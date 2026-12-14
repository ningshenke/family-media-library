//! Use explicit sidecars or cover images embedded in indexed, unchanged local media.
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
use std::{collections::VecDeque, fs, io::Read, path::Path as FsPath, sync::Mutex};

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

// The cache lives in one server instance and holds re-encoded thumbnails
// (including negative results), never source bytes, paths or playback tokens.
// Each caller checks the current file and its authorization before consulting it.
#[derive(Default)]
pub(crate) struct Cache(Mutex<VecDeque<(String, Option<Still>)>>);

impl Cache {
    fn get(&self, file: &fs::File, digest: &str, size: u64, stamp: i64) -> Option<Still> {
        let valid = || {
            file.metadata().is_ok_and(|m| {
                m.is_file() && m.len() == size && modified_ns(&m).ok() == Some(stamp)
            })
        };
        if !valid() {
            return None;
        }
        {
            let mut entries = self.0.lock().ok()?;
            if let Some(i) = entries.iter().position(|(id, _)| id == digest) {
                let pair = entries.remove(i)?;
                let hit = pair.1.clone();
                entries.push_back(pair);
                return hit;
            }
        }
        let output = crate::music::inspect(file, true).ok()?;
        if !valid() || output.metadata().ok()?.len() > LIMIT {
            return None;
        }
        let mut data = Vec::new();
        output.take(LIMIT + 1).read_to_end(&mut data).ok()?;
        let image = if data.is_empty() {
            None
        } else {
            covers::thumbnail(data).ok()
        };
        let mut entries = self.0.lock().ok()?;
        entries.retain(|(id, _)| id != digest);
        entries.push_back((digest.to_owned(), image.clone()));
        let bytes = |art: &Option<Still>| art.as_ref().map_or(0, |(_, v)| v.len());
        let mut used: usize = entries.iter().map(|(_, v)| bytes(v)).sum();
        while entries.len() > 256 || used > 12 * 1024 * 1024 {
            used -= bytes(&entries.pop_front()?.1);
        }
        image
    }
}

fn checked_path(
    root: &FsPath,
    relative: &str,
    size: u64,
    stamp: i64,
) -> Option<std::path::PathBuf> {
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
    Some(file)
}

fn poster(root: &FsPath, file: &FsPath, audio: bool) -> Option<Still> {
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
fn player_jpeg(source: crate::audio_guide::Source, cache: &Cache) -> Option<String> {
    let relative = source.path.strip_prefix(&source.root).ok()?.to_str()?;
    let file = checked_path(&source.root, relative, source.size, source.stamp)?;
    let (_, data) = poster(&source.root, &file, true)
        .or_else(|| cache.get(&source.file, &source.id, source.size, source.stamp))?;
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
        Ok::<_, Error>(player_jpeg(source, &store.embedded_art))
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
    get(store, id, headers, Target::Video).await
}

pub async fn audio(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    get(store, id, headers, Target::Album).await
}

pub async fn track(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    get(store, id, headers, Target::Track).await
}

#[derive(Clone, Copy)]
enum Target {
    Video,
    Album,
    Track,
}

async fn get(store: Store, id: String, headers: HeaderMap, target: Target) -> Result<Response> {
    let key = session(&headers)?;
    let audio = !matches!(target, Target::Video);
    let locations = store.work(move |db| {
        user(db, &key)?;
        let sql = if audio {
            let field=if matches!(target,Target::Track) {"c.id"} else {"c.book"};
            format!("SELECT c.path,c.size,c.mtime_ns,c.is_music,c.digest FROM audio_chapters c
                WHERE {field}=? AND c.available AND NOT EXISTS(SELECT 1 FROM archived_media a
                WHERE a.kind=CASE WHEN c.is_music THEN 'music' ELSE 'audiobooks' END AND a.item=c.id)
                ORDER BY c.ordinal,c.id LIMIT 4")
        } else {
            "SELECT f.path,v.size,f.mtime_ns,0,'' FROM video_files f JOIN videos v ON v.id=f.video
                WHERE f.video=? AND NOT EXISTS(SELECT 1 FROM archived_media a
                WHERE a.kind='videos' AND a.item=f.video) ORDER BY f.path LIMIT 4".to_owned()
        };
        let mut query = db.prepare(&sql)?;
        let rows = query.query_map([id], |r| {
            Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,
                r.get::<_,bool>(3)?,r.get::<_,String>(4)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }).await?;
    let permit = store
        .cover_work
        .acquire_owned()
        .await
        .map_err(Error::internal)?;
    let still = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        desktop_volume()?;
        let mut candidates = Vec::new();
        // Preserve the first four files' explicit artwork, even when a prior
        // track contains a different embedded image.
        for (path, size, stamp, music, digest) in locations {
            let Ok(size) = u64::try_from(size) else {
                continue;
            };
            let root = if !audio {
                Some(&store.videos)
            } else if music {
                store.music.as_ref()
            } else {
                store.audiobooks.as_ref()
            };
            let Some(root) = root else { continue };
            let Some(real) = checked_path(root, &path, size, stamp) else {
                continue;
            };
            if let Some(still) = poster(root, &real, audio) {
                return Ok::<_, Error>(Some(still));
            }
            if audio {
                candidates.push((root, path, digest, size, stamp));
            }
        }
        Ok(candidates
            .into_iter()
            .find_map(|(root, path, digest, size, stamp)| {
                let file = fs::File::open(checked_path(root, &path, size, stamp)?).ok()?;
                store.embedded_art.get(&file, &digest, size, stamp)
            }))
    })
    .await
    .map_err(Error::internal)??;
    let private = [(header::CACHE_CONTROL, "private, no-store")];
    Ok(match still {
        Some((mime, data)) => (private, [(header::CONTENT_TYPE, mime)], data).into_response(),
        None => (StatusCode::NO_CONTENT, private).into_response(),
    })
}
