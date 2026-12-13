use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
    format::{self, Book},
};
use axum::{
    Json,
    extract::{Path, Query, Request, State},
    http::{HeaderMap, StatusCode},
};
use futures_util::StreamExt;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::Read,
    path::Path as FsPath,
};
use tokio::io::AsyncWriteExt;
use walkdir::WalkDir;

fn missing() -> Error {
    Error(
        StatusCode::NOT_FOUND,
        "书籍或阅读位置不存在，请刷新书库".into(),
    )
}
pub(crate) fn portable_name(name: &str) -> Result<()> {
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if name.is_empty()
        || name.len() > 220
        || name.trim() != name
        || name.starts_with('.')
        || name.ends_with('.')
        || name
            .chars()
            .any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c))
        || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|n| {
                matches!(
                    n,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        })
    {
        return Err(Error::bad("请使用可在 Windows 与 Linux 保存的普通文件名"));
    }
    Ok(())
}
pub(crate) fn index(tx: &Transaction, id: &str, path: &str, book: Option<Book>) -> Result<()> {
    if let Some(book) = book {
        let indexed_format = if id.starts_with("dir-") {
            Some("comic-dir")
        } else {
            format::format(path)
        };
        let n = tx.execute(
            "INSERT INTO books VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING",
            params![id, book.title, indexed_format, book.pages.len() as i64],
        )?;
        if matches!(indexed_format, Some("epub" | "kindle")) {
            tx.execute("INSERT INTO book_embedded(book,fields) VALUES(?,?) ON CONFLICT(book) DO UPDATE SET fields=excluded.fields", params![id,Value::Object(book.metadata).to_string()])?;
        }
        if n > 0 {
            if let Some(bytes) = &book.kindle {
                crate::kindle::store(tx, id, bytes)?;
            }
            if let Some(pdf) = book.pdf {
                tx.execute(
                    "INSERT INTO pdf_books VALUES(?,?,?)",
                    params![
                        id,
                        pdf.reflow,
                        serde_json::to_string(&pdf.outline).map_err(Error::internal)?
                    ],
                )?;
            }
            let mut insert = tx.prepare("INSERT INTO pages VALUES(?,?,?,?)")?;
            for (i, page) in book.pages.iter().enumerate() {
                insert.execute(params![id, i as i64, page.heading, page.body])?;
            }
            if let Some(format) = indexed_format {
                crate::reading_status::measure_book(tx, id, format)?;
            }
            let mut image = tx.prepare(
                "INSERT INTO comic_pages(book,page,file,entry,mime,sha256) VALUES(?,?,?,?,?,?)",
            )?;
            for (i, p) in book.comic.into_iter().enumerate() {
                image.execute(params![id, i as i64, p.file, p.entry, p.mime, p.sha])?;
            }
        }
        if matches!(indexed_format, Some("epub" | "kindle")) {
            crate::epub::store_layout(tx, id, &book.pages, &book.publication_order)?;
            crate::publication_nav::store(tx, id, book.publication_nav, &book.pages, n > 0)?;
        }
    }
    tx.execute(
        "INSERT INTO locations VALUES(?,?) ON CONFLICT(path) DO UPDATE SET book=excluded.book",
        params![path, id],
    )?;
    Ok(())
}
fn parsed(db: &Connection, id: &str, name: &str, data: &[u8]) -> Result<Option<Book>> {
    let known: Option<String> = db
        .query_row("SELECT format FROM books WHERE id=?", [id], |r| r.get(0))
        .optional()?;
    match known {
        Some(known) if format::format(name) == Some(known.as_str()) => {
            let needs_metadata = matches!(known.as_str(),"epub"|"kindle")
                && !db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM epub_layouts l JOIN book_embedded e USING(book) JOIN publication_navigation n USING(book) WHERE l.book=?)",
                    [id],
                    |r| r.get::<_, bool>(0),
                )?;
            if needs_metadata {
                format::parse(name, data).map(Some)
            } else {
                Ok(None)
            }
        }
        Some(_) => Err(Error::bad("文件扩展名与已识别内容格式不一致")),
        None => format::parse(name, data).map(Some),
    }
}
pub(crate) fn upgrade_epub(db: &mut Connection, root: &FsPath, id: &str) -> Result<()> {
    let paths: Vec<String> = db.prepare("SELECT l.path FROM locations l JOIN books b ON b.id=l.book
        WHERE b.id=? AND b.format IN('epub','kindle') AND (NOT EXISTS(SELECT 1 FROM epub_layouts WHERE book=b.id) OR NOT EXISTS(SELECT 1 FROM publication_navigation WHERE book=b.id))")?
        .query_map([id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    for path in paths {
        if let Ok(bytes) = read_limited_book(root, &root.join(&path), format::file_limit(&path))
            && digest(&bytes) == id
            && let Ok(book) = if format::format(&path) == Some("kindle") {
                crate::kindle::publication(db, id, &bytes)
                    .and_then(|data| format::parse("rendition.epub", &data))
            } else {
                format::parse(&path, &bytes)
            }
        {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let still_current: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM locations WHERE path=? AND book=?
                AND (NOT EXISTS(SELECT 1 FROM epub_layouts WHERE book=?3) OR NOT EXISTS(SELECT 1 FROM publication_navigation WHERE book=?3)))",
                params![path, id, id],
                |r| r.get(0),
            )?;
            if still_current {
                index(&tx, id, &path, Some(book))?;
            }
            tx.commit()?;
            break;
        }
    }
    Ok(())
}
pub(crate) fn parse_file(
    db: &Connection,
    root: &FsPath,
    path: &FsPath,
    name: &str,
) -> Result<(String, Option<Book>)> {
    if format::format(name) != Some("cbz") {
        let data = read_limited_book(root, path, format::file_limit(name))?;
        let id = digest(&data);
        let book = parsed(db, &id, name, &data)?;
        return Ok((id, book));
    }
    let path = path.canonicalize()?;
    if !path.starts_with(root) {
        return Err(Error::bad("漫画不在书库内"));
    }
    let id = crate::comic::file_digest(&path)?;
    let known: Option<String> = db
        .query_row("SELECT format FROM books WHERE id=?", [&id], |r| r.get(0))
        .optional()?;
    if let Some(format) = known {
        if format != "cbz" {
            return Err(Error::bad("文件扩展名与已识别内容格式不一致"));
        }
        return Ok((id, None));
    }
    let mut book = crate::comic::archive(&path)?;
    book.title = FsPath::new(name)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    if crate::comic::file_digest(&path)? != id {
        return Err(Error::bad("漫画在扫描期间变化，请重试"));
    }
    Ok((id, Some(book)))
}
pub(crate) fn ingest_busy() -> Error {
    Error(
        StatusCode::TOO_MANY_REQUESTS,
        "书库正在上传或扫描，请稍后重试".into(),
    )
}
#[derive(Deserialize)]
pub struct Upload {
    name: String,
    #[serde(rename = "onConflict")]
    policy: Option<crate::book_upload::Conflict>,
}
pub async fn upload(
    State(store): State<Store>,
    Query(q): Query<Upload>,
    req: Request,
) -> Result<Json<Value>> {
    let key = session(req.headers())?;
    let auth_key = key.clone();
    store
        .work(move |db| crate::book_upload::uploader(db, &auth_key).map(|_| ()))
        .await?;
    portable_name(&q.name)?;
    format::format(&q.name)
        .ok_or_else(|| Error::bad("请选择 TXT、EPUB、无 DRM Kindle、PDF 或 CBZ/ZIP 文件"))?;
    let permit = store
        .ingest
        .clone()
        .try_acquire_owned()
        .map_err(|_| ingest_busy())?;
    let root = store.books.clone();
    let staging = root.join(".reader-staging");
    tokio::fs::create_dir_all(&staging).await?;
    if staging.canonicalize()? != staging {
        return Err(Error::bad("暂存目录必须位于书库内"));
    }
    let package = tempfile::tempdir_in(&staging)?;
    let staged = package.path().join(&q.name);
    let mut file = tokio::fs::File::create_new(&staged).await?;
    let limit = format::file_limit(&q.name);
    let mut received = 0usize;
    let mut stream = req.into_body().into_data_stream();
    while let Some(chunk) = tokio::time::timeout(std::time::Duration::from_secs(120), stream.next())
        .await
        .map_err(|_| Error(StatusCode::REQUEST_TIMEOUT, "上传超时".into()))?
    {
        let chunk = chunk.map_err(|_| Error::bad("上传传输中断，请重试"))?;
        received = received.saturating_add(chunk.len());
        if received > limit {
            return Err(Error(
                StatusCode::PAYLOAD_TOO_LARGE,
                format!("文件超过 {} MiB", limit / 1024 / 1024),
            ));
        }
        file.write_all(&chunk).await?;
    }
    file.sync_all().await?;
    drop(file);
    store
        .work(move |db| {
            let _permit = permit;
            crate::book_upload::uploader(db, &key)?;
            let uploads = root.join("上传");
            fs::create_dir_all(&uploads)?;
            if uploads.canonicalize()? != uploads {
                return Err(Error::bad("上传目录必须位于书库内"));
            }
            let (id, book) = parse_file(db, &root, &staged, &q.name)?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let who = crate::book_upload::uploader(&tx, &key)?;
            let policy = q.policy.unwrap_or(if who.admin {
                crate::book_upload::Conflict::Fail
            } else {
                crate::book_upload::Conflict::Rename
            });
            let Some(name) =
                crate::book_upload::destination(&tx, &root, &q.name, policy, "", None)?
            else {
                return Ok(Json(json!({"skipped":true,"name":q.name})));
            };
            let folder = crate::book_upload::folder(&name);
            let target = uploads.join(&folder);
            if name != q.name {
                fs::rename(&staged, package.path().join(&name))?;
            }
            let relative = format!("上传/{folder}/{name}");
            index(&tx, &id, &relative, book)?;
            // Publishing a populated directory also works on mounts without hard links.
            fs::rename(package.path(), &target).map_err(|e| {
                if target.exists() {
                    Error::conflict("同名文件已存在，请改名后再上传")
                } else {
                    Error::internal(e)
                }
            })?;
            tx.commit()?;
            Ok(Json(json!({"id":id,"path":relative})))
        })
        .await
}
pub(crate) fn read_book(root: &FsPath, path: &FsPath) -> Result<Vec<u8>> {
    read_limited_book(
        root,
        path,
        format::file_limit(path.to_str().unwrap_or_default()),
    )
}
fn read_limited_book(root: &FsPath, path: &FsPath, limit: usize) -> Result<Vec<u8>> {
    let actual = path.canonicalize()?;
    if !actual.starts_with(root) {
        return Err(Error::bad("书籍路径不在挂载目录内"));
    }
    let f = File::open(&actual)?;
    if f.metadata()?.len() > limit as u64 {
        return Err(Error::bad("文件超过该格式的大小上限"));
    }
    let mut bytes = Vec::new();
    f.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(Error::bad("文件超过该格式的大小上限"));
    }
    Ok(bytes)
}
pub async fn scan(State(store): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    scan_mounted(store, Some(session(&h)?)).await
}

/// The maintenance CLI runs with the service stopped and the production mounts attached.
pub async fn scan_offline(store: Store) -> Result<Value> {
    Ok(scan_mounted(store, None).await?.0)
}

async fn scan_mounted(store: Store, key: Option<String>) -> Result<Json<Value>> {
    let root = store.books.clone();
    let gate = store.ingest.clone();
    store
        .work(move |db| {
            if let Some(key) = key { user(db, &key)?.require_admin()?; }
            crate::db::desktop_volume()?;
            let _permit = gate.try_acquire_owned().map_err(|_| ingest_busy())?;
            db.execute_batch("CREATE TEMP TABLE seen(path TEXT PRIMARY KEY)")?;
            let mut files = 0;
            let mut failures = Vec::new();
            let mut failed = 0;
            let mut claimed = std::collections::HashSet::new();
            let (mut separate,pending)=crate::originals::scan_roots(db,&root)?;
            let known = db.prepare("SELECT id FROM books WHERE format='comic-dir'")?
                .query_map([], |row| row.get::<_,String>(0))?
                .collect::<rusqlite::Result<std::collections::HashSet<_>>>()?;
            db.execute("INSERT OR IGNORE INTO seen SELECT l.path FROM locations l JOIN comic_group_jobs j ON j.state='pending'
                AND (l.path=j.source OR substr(l.path,1,length(j.source)+1)=j.source||'/' OR l.path=j.target OR substr(l.path,1,length(j.target)+1)=j.target||'/')",[])?;
            for item in WalkDir::new(&root)
                .follow_links(false)
                .into_iter()
                .filter_entry(|e| {
                    e.depth()==0 || (!e.file_name().to_string_lossy().starts_with('.') && !pending.contains(e.path()))
                })
            {
                let item = item.map_err(Error::internal)?;
                if item.depth() == 0 || !(item.file_type().is_file() || item.file_type().is_dir()) {
                    continue;
                }
                let relative = item.path().strip_prefix(&root).map_err(Error::internal)?;
                let Some(path) = relative.to_str() else {
                    continue;
                };
                let path = path.replace(std::path::MAIN_SEPARATOR, "/");
                let directory = item.file_type().is_dir();
                if directory && (path == "上传" || claimed.contains(item.path())) {
                    continue;
                }
                if !directory && format::format(&path).is_none() {
                    continue;
                }
                let result = (|| -> Result<bool> {
                    let (id, book) = if directory {
                        let Some((id, book, children)) =
                            crate::comic::scan_directory(&root, item.path(), &mut separate, &known)?
                        else {
                            return Ok(false);
                        };
                        claimed.extend(children);
                        (id, Some(book))
                    } else {
                        parse_file(db, &root, item.path(), &path)?
                    };
                    let tx = db.transaction()?;
                    index(&tx, &id, &path, book)?;
                    tx.execute("INSERT INTO seen VALUES(?)", [&path])?;
                    tx.commit()?;
                    Ok(true)
                })();
                match result {
                    Ok(true) => files += 1,
                    Ok(false) => {}
                    Err(e) if e.0 == StatusCode::BAD_REQUEST => {
                        failed += 1;
                        if failures.len() < 50 {
                            failures.push(json!({"path":path,"reason":e.1}));
                        }
                    }
                    Err(e) => return Err(e),
                }
            }
            crate::db::desktop_volume()?;
            db.execute(
                "DELETE FROM locations WHERE path IN (SELECT path FROM shared_locations) AND path NOT IN (SELECT path FROM seen)",
                [],
            )?;
            Ok(Json(
                json!({"indexed":files,"failed":failed,"errors":failures}),
            ))
        })
        .await
}
pub(crate) fn available(db: &Connection, uid: i64, id: &str) -> Result<()> {
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM book_access WHERE book=?1 AND owner IN(0,?2))",
        params![id, uid],
        |r| r.get::<_, bool>(0),
    )? {
        Ok(())
    } else {
        Err(missing())
    }
}
#[derive(Deserialize)]
pub struct Shelf {
    on: bool,
}
pub async fn shelf(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(s): Json<Shelf>,
) -> Result<StatusCode> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            available(db, uid, &id)?;
            if s.on {
                db.execute(
                    "INSERT OR IGNORE INTO shelf(user_id,book) VALUES(?,?)",
                    params![uid, id],
                )?;
            } else {
                db.execute(
                    "DELETE FROM shelf WHERE user_id=? AND book=?",
                    params![uid, id],
                )?;
            }
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
pub async fn detail(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let root = store.books.clone();
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            available(db, uid, &id)?;
            upgrade_epub(db,&root,&id)?;
            let artwork=crate::epub::image_publication(db,&id)?;
            let saved = db
                .query_row(
                    "SELECT page,offset,revision,image_y FROM progress
                     LEFT JOIN comic_positions USING(user_id,book,revision) WHERE user_id=? AND book=?",
                    params![uid, id],
                    |r| {
                        Ok((
                            r.get::<_, u32>(0)?,
                            r.get::<_, u32>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, Option<u32>>(3)?,
                        ))
                    },
                )
                .optional()?;
            let online=id.starts_with("net-");
            let mut query = db.prepare(if online {
                "SELECT slot,title FROM network_chapters WHERE book=? AND ordering IS NOT NULL ORDER BY ordering"
            } else if artwork {
                "SELECT p.number,p.heading FROM epub_layouts l,json_each(l.page_order) j JOIN pages p ON p.book=l.book AND p.number=j.value
                 WHERE l.book=? AND p.heading IS NOT NULL ORDER BY j.key"
            } else {
                "SELECT number,heading FROM pages WHERE book=? AND heading IS NOT NULL ORDER BY number"
            })?;
            let chapters = query.query_map([&id], |row| {
                let number: u32 = row.get(0)?;
                let title: String = row.get(1)?;
                Ok(json!({"page":number, "title":title}))
            })?;
            let toc = chapters.collect::<rusqlite::Result<Vec<_>>>()?;
            let publication_toc=if artwork{Vec::new()}else{crate::publication_nav::text_toc(db,&id)?};
            let page_order:Vec<u32>=if artwork {
                let raw:String=db.query_row("SELECT page_order FROM epub_layouts WHERE book=?",[&id],|r|r.get(0))?;
                serde_json::from_str(&raw).map_err(Error::internal)?
            }else{Vec::new()};
            let first=if online || artwork {toc.first().and_then(|x|x["page"].as_u64()).unwrap_or(0) as u32}else{0};
            let (page,offset,revision,image_y)=saved.unwrap_or((first,0,0,None));
            let mut spans = db.prepare("SELECT units FROM reading_spans WHERE book=? AND total>0 ORDER BY page")?;
            let page_units = spans.query_map([&id], |row| row.get::<_,u32>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            let mut extensions = Vec::new();
            if online {
                let mut q = db.prepare("SELECT page,sha256 FROM chapter_extensions WHERE book=? ORDER BY page")?;
                extensions = q.query_map([&id], |row| Ok(json!({"page":row.get::<_,u32>(0)?,"sha256":row.get::<_,String>(1)?})))?
                    .collect::<rusqlite::Result<_>>()?;
            }
            let (pages, format): (u32, String) = db.query_row("SELECT pages,format FROM books WHERE id=?",[&id],|r| Ok((r.get(0)?,r.get(1)?)))?;
            Ok(Json(
                json!({"format":format,"networkEdition":Value::Null,"pageUnits":page_units,"chapterExtensions":extensions, "imagePublication":artwork, "pageOrder":page_order, "pages":pages, "correctionRevision":crate::corrections::revision(db,uid,&id)?, "txtLayout":crate::txt_layout::for_book(db,uid,&id)?, "cover":crate::covers::state(db,uid,&id)?, "title":crate::metadata::effective_title(db,uid,&id)?, "page":page, "offset":offset, "revision":revision, "imageY":image_y, "toc":toc,"publicationToc":publication_toc, "pdf":crate::pdf::settings(db,uid,&id)?, "shelf":crate::reading_status::snapshot(db,uid,&id)?}),
            ))
        })
        .await
}
pub async fn page(
    State(store): State<Store>,
    Path((id, num)): Path<(String, u32)>,
    h: HeaderMap,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            available(db, uid, &id)?;
            let body: String = db
                .query_row(
                    "SELECT body FROM pages WHERE book=? AND number=?",
                    params![id, num],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(|| {
                    if id.starts_with("net-") {
                        Error::conflict("旧书的此章节尚未缓存")
                    } else {
                        missing()
                    }
                })?;
            Ok(Json(json!({"page":num,"text":body})))
        })
        .await
}
