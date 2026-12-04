use super::*;
use crate::{
    format, library,
    upload_io::{make_dir, ordinary},
};
use rusqlite::TransactionBehavior;
use sha2::{Digest, Sha256};
use std::fs;
use tokio::io::AsyncWriteExt;
pub(super) async fn acquire(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(input): Json<Acquire>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let cfg = context(&store, &key, &id).await?;
    let net = &store.opds_input;
    let Target::File {
        url,
        ext,
        title,
        author,
        hash,
    } = net.read(&cfg, &input.reference)?
    else {
        return Err(invalid());
    };
    let _transfer = net.permit()?;
    let mut response = net.response(&cfg, http_url(&url)?, true).await?;
    let response_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim();
    if matches!(
        response_type,
        "text/html" | "application/xhtml+xml" | "application/json" | "application/atom+xml"
    ) {
        return Err(Error::bad("下载地址返回了网页或目录，请检查原件授权"));
    }
    let filename = format!("original.{ext}");
    let limit = format::file_limit(&filename) as u64;
    let too_large = || {
        Error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "远端原件超过此格式的大小上限".into(),
        )
    };
    if response.content_length().is_some_and(|n| n > limit) {
        return Err(too_large());
    }
    let root = store.books.clone();
    let managed = root.join(".reader-acquired");
    make_dir(&managed)?;
    let stage = tempfile::Builder::new()
        .prefix(".incoming-")
        .tempdir_in(&managed)?;
    let path = stage.path().join(&filename);
    let mut file = tokio::fs::File::create_new(&path).await?;
    let mut sha = Sha256::new();
    let mut size = 0u64;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| Error::bad("书籍下载中断，请重试"))?
    {
        size += chunk.len() as u64;
        if size > limit {
            return Err(too_large());
        }
        file.write_all(&chunk).await?;
        sha.update(&chunk);
    }
    file.sync_all().await?;
    drop(file);
    let identity = hex::encode(sha.finalize());
    if size == 0 || hash.is_some_and(|h| h != identity) {
        return Err(Error::conflict("下载原件为空或与目录的内容标识不一致"));
    }
    let gate = store.ingest.clone();
    store
        .work(move |db| {
            // Retain the tempfile guard until the last possible use, including parser failures.
            let stage = stage;
            let _permit = gate
                .try_acquire_owned()
                .map_err(|_| library::ingest_busy())?;
            let (actual, mut parsed) = library::parse_file(db, &root, &path, &filename)?;
            if actual != identity {
                return Err(Error::conflict("临时文件发生变化，请重新获取"));
            }
            if let Some(book) = parsed.as_mut() {
                if book.title == "original" || book.title.trim().is_empty() {
                    book.title = title.clone();
                }
                if !author.is_empty() && !book.metadata.contains_key("author") {
                    book.metadata.insert("author".into(), json!(author));
                }
            }
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if !cfg.same(&remote(&tx, &key, &id)?) {
                return Err(invalid());
            }
            ordinary(&managed)?;
            let destination = managed.join(&identity);
            let relative = format!(".reader-acquired/{identity}/{filename}");
            if destination.try_exists()? {
                ordinary(&destination)?;
                let existing = destination.join(&filename);
                if !existing.try_exists()? {
                    // Identical bytes may have different Kindle or ZIP filename extensions.
                    let found = fs::read_dir(&destination)?
                        .filter_map(|e| e.ok())
                        .find(|e| {
                            e.file_name()
                                .to_str()
                                .is_some_and(|n| format::format(n) == format::format(&filename))
                        });
                    if let Some(found) = found {
                        let name = found.file_name().to_string_lossy().into_owned();
                        ordinary(&found.path())?;
                        if crate::comic::file_digest(&found.path())? != identity {
                            return Err(Error::conflict("已有原件已变化，请检查存储"));
                        }
                        return register(
                            tx,
                            &cfg,
                            &identity,
                            &format!(".reader-acquired/{identity}/{name}"),
                            parsed,
                        );
                    }
                    return Err(Error::conflict("已有原件格式不同，请检查存储"));
                }
                ordinary(&existing)?;
                if crate::comic::file_digest(&existing)? != identity {
                    return Err(Error::conflict("已有原件已变化，请检查存储"));
                }
            } else {
                fs::rename(stage.path(), &destination)?;
            }
            register(tx, &cfg, &identity, &relative, parsed)
        })
        .await
}
fn register(
    tx: rusqlite::Transaction<'_>,
    cfg: &Remote,
    id: &str,
    relative: &str,
    book: Option<format::Book>,
) -> Result<Json<Value>> {
    tx.execute(
        "INSERT OR IGNORE INTO opds_owners VALUES(?,?)",
        params![id, cfg.uid],
    )?;
    // The normal local index stores embedded metadata for EPUB and Kindle.
    // Keep the remote creator for newly acquired formats without a metadata index.
    let extra = book
        .as_ref()
        .filter(|b| {
            !b.metadata.is_empty() && !matches!(format::format(relative), Some("epub" | "kindle"))
        })
        .map(|b| json!(b.metadata).to_string());
    library::index(&tx, id, relative, book)?;
    if let Some(fields) = extra {
        tx.execute(
            "INSERT OR IGNORE INTO book_embedded(book,fields) VALUES(?,?)",
            params![id, fields],
        )?;
    }
    tx.execute(
        "INSERT OR IGNORE INTO shelf(user_id,book) VALUES(?,?)",
        params![cfg.uid, id],
    )?;
    tx.commit()?;
    Ok(Json(json!({"id":id})))
}
