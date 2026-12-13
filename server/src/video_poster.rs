//! Read only explicitly named stills next to an indexed, unchanged local film.
//! Only a bounded, re-encoded thumbnail leaves the server (no EXIF or source path).
use crate::{
    auth::{session, user},
    covers,
    db::{Error, Result, Store, desktop_volume},
    video_scan::modified_ns,
};
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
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

fn poster(root: &FsPath, relative: &str, size: u64, stamp: i64) -> Option<Still> {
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
    let mut names = vec![format!("{stem}-poster"), format!("{stem}.poster")];
    // The shared root may contain unrelated titles and personal pictures.
    if parent != root {
        names.extend(["poster".to_string(), "cover".to_string()]);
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

pub async fn get(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    let key = session(&headers)?;
    let locations = store
        .work(move |db| {
            user(db, &key)?;
            let mut query = db.prepare(
                "SELECT f.path,v.size,f.mtime_ns FROM video_files f JOIN videos v ON v.id=f.video
             WHERE f.video=? AND NOT EXISTS(SELECT 1 FROM archived_media a
             WHERE a.kind='videos' AND a.item=f.video) ORDER BY f.path LIMIT 4",
            )?;
            let rows = query.query_map([id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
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
        Ok::<_, Error>(locations.into_iter().find_map(|(path, size, stamp)| {
            poster(&store.videos, &path, size.try_into().ok()?, stamp)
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
