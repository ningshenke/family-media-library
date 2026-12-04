use super::{Client, feed::mime, missing};
use crate::{
    covers,
    db::{Error, Result, Store},
    format, video_stream,
};
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::Response,
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use rusqlite::params;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Write},
    path::{Path as FsPath, PathBuf},
    sync::Arc,
};

#[derive(Deserialize)]
pub struct Image {
    #[serde(default)]
    thumbnail: bool,
}
pub async fn cover(
    State(store): State<Store>,
    Path(id): Path<String>,
    Query(view): Query<Image>,
    headers: HeaderMap,
) -> Result<Response> {
    let client = Client::from(&headers)?;
    covers::load(
        store,
        id,
        covers::public_view(view.thumbnail),
        move |db, id| client.book(db, id),
    )
    .await
}

// A content identity is a SHA-256 of the complete original. Transfer the checked snapshot so
// an in-place edit during a slow download cannot change the bytes represented by its ETag.
fn snapshot(root: &FsPath, relative: &str, id: &str, temp: &FsPath) -> Result<Option<(File, u64)>> {
    let Some(path) = root
        .join(relative)
        .canonicalize()
        .ok()
        .filter(|p| p.starts_with(root) && p.is_file())
    else {
        return Ok(None);
    };
    let Ok(source) = File::open(path) else {
        return Ok(None);
    };
    let limit = format::file_limit(relative) as u64;
    let size = source.metadata()?.len();
    if size == 0 || size > limit {
        return Ok(None);
    }
    std::fs::create_dir_all(temp)?;
    let mut copy = tempfile::tempfile_in(temp)?;
    let mut reader = source.take(size + 1);
    let mut sha = Sha256::new();
    let mut count = 0;
    let mut buffer = vec![0u8; 128 * 1024];
    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        sha.update(&buffer[..n]);
        copy.write_all(&buffer[..n])?;
        count += n as u64;
    }
    if count != size || hex::encode(sha.finalize()) != id {
        return Ok(None);
    }
    Ok(Some((copy, count)))
}

pub async fn content(
    State(store): State<Store>,
    Path(id): Path<String>,
    method: Method,
    headers: HeaderMap,
) -> Result<Response> {
    let client = Client::from(&headers)?;
    let root = store.books.clone();
    let check_id = id.clone();
    let gate = store.opds_transfers.clone();
    let temp = std::env::var_os("OPDS_TEMP_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let (file, size, filename, format, permit) = store
        .work(move |db| {
            client.book(db, &check_id)?;
            let permit = gate.try_acquire_owned().map_err(|_| {
                Error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "其他下载正在进行，请稍后重试".into(),
                )
            })?;
            let format: String =
                db.query_row("SELECT format FROM books WHERE id=?", [&check_id], |r| {
                    r.get(0)
                })?;
            let paths = db
                .prepare("SELECT path FROM locations WHERE book=? ORDER BY path")?
                .query_map([&check_id], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for path in paths {
                if crate::format::format(&path) != Some(format.as_str()) {
                    continue;
                }
                if let Some((file, size)) = snapshot(&root, &path, &check_id, &temp)? {
                    let tx = db.transaction()?;
                    client.book(&tx, &check_id)?;
                    if !tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM locations WHERE path=? AND book=?)",
                        params![path, check_id],
                        |r| r.get::<_, bool>(0),
                    )? {
                        continue;
                    }
                    let name = FsPath::new(&path)
                        .file_name()
                        .and_then(|v| v.to_str())
                        .ok_or_else(missing)?
                        .to_owned();
                    return Ok((file, size, name, format, permit));
                }
            }
            Err(Error::conflict("原件已变更或不在书库目录，请重新扫描"))
        })
        .await?;
    let mut res = video_stream::serve_file(
        file,
        &id,
        mime(&format),
        size,
        Some(Arc::new(permit)),
        method,
        &headers,
    )
    .await?;
    res.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        format!(
            "attachment; filename*=UTF-8''{}",
            utf8_percent_encode(&filename, NON_ALPHANUMERIC)
        )
        .parse()
        .map_err(Error::internal)?,
    );
    Ok(res)
}
