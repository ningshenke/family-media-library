use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
    format::{Archive, entry, find, resolve, xml},
    library::{available, read_book},
};
use axum::{
    Json,
    body::{Body, to_bytes},
    extract::{Path, Query, Request, State},
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    io::{Cursor, Read},
    path::Path as FsPath,
};

const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_PIXELS: u64 = 24_000_000;

struct Picture {
    original: Vec<u8>,
    mime: &'static str,
    thumb: Vec<u8>,
    thumb_mime: &'static str,
}
impl Picture {
    fn decode(original: Vec<u8>) -> Result<Self> {
        Self::scaled(original, 480, 720)
    }

    fn scaled(original: Vec<u8>, width: u32, height: u32) -> Result<Self> {
        if original.len() > MAX_BYTES {
            return Err(Error::bad("封面文件超过 8 MiB"));
        }
        let invalid = || Error::bad("请选择完整的 JPEG、PNG、GIF、WebP 或 BMP 图片");
        let format = image::guess_format(&original).map_err(|_| invalid())?;
        if !matches!(
            format,
            ImageFormat::Jpeg
                | ImageFormat::Png
                | ImageFormat::Gif
                | ImageFormat::WebP
                | ImageFormat::Bmp
        ) {
            return Err(invalid());
        }
        let mut reader = ImageReader::with_format(Cursor::new(&original), format);
        let mut limits = Limits::default();
        limits.max_image_width = Some(12000);
        limits.max_image_height = Some(12000);
        limits.max_alloc = Some(128 * 1024 * 1024);
        reader.limits(limits);
        let mut decoder = reader.into_decoder().map_err(|_| invalid())?;
        let (w, h) = decoder.dimensions();
        if w == 0
            || h == 0
            || u64::from(w) * u64::from(h) > MAX_PIXELS
            || decoder.total_bytes() > 128 * 1024 * 1024
        {
            return Err(Error::bad("封面像素超出处理范围"));
        }
        let orientation = decoder.orientation().map_err(|_| invalid())?;
        let mut pixels = DynamicImage::from_decoder(decoder).map_err(|_| invalid())?;
        pixels.apply_orientation(orientation);
        if pixels.width() > width || pixels.height() > height {
            pixels = pixels.thumbnail(width, height);
        }
        let mut thumb = Cursor::new(Vec::new());
        let encoded = if pixels.color().has_alpha() {
            ImageFormat::Png
        } else {
            ImageFormat::Jpeg
        };
        pixels
            .write_to(&mut thumb, encoded)
            .map_err(Error::internal)?;
        Ok(Self {
            original,
            mime: format.to_mime_type(),
            thumb: thumb.into_inner(),
            thumb_mime: encoded.to_mime_type(),
        })
    }
    fn insert(&self, db: &Connection, id: &str) -> Result<()> {
        db.execute("INSERT INTO cover_images(id,mime,original,thumb_mime,thumb,thumb_sha) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
            params![id,self.mime,self.original,self.thumb_mime,self.thumb,digest(&self.thumb)])?;
        Ok(())
    }
}

/// Re-encode sidecar artwork for a wide playback banner without returning
/// the source image, private metadata or user-controlled dimensions.
pub(crate) fn video_banner(bytes: Vec<u8>) -> Result<(&'static str, Vec<u8>)> {
    let image = Picture::scaled(bytes, 1280, 720)?;
    Ok((image.thumb_mime, image.thumb))
}

pub(crate) fn thumbnail(bytes: Vec<u8>) -> Result<(&'static str, Vec<u8>)> {
    let image = Picture::decode(bytes)?;
    Ok((image.thumb_mime, image.thumb))
}

/// Share cover decoding limits, EXIF handling and metadata-free re-encoding.
pub(crate) fn comic_thumbnail(bytes: Vec<u8>) -> Result<(&'static str, Vec<u8>)> {
    let image = Picture::scaled(bytes, 240, 320)
        .map_err(|_| Error::bad("图页无法缩略，请按页码打开原图"))?;
    Ok((image.thumb_mime, image.thumb))
}

fn epub_picture(data: &[u8]) -> Option<Picture> {
    let mut zip = Archive::new(Cursor::new(data)).ok()?;
    let mut xml_budget = 3 * 1024 * 1024;
    let container = entry(&mut zip, "META-INF/container.xml", &mut xml_budget).ok()?;
    let container = xml(&container).ok()?;
    let opf = find(container.root(), "rootfile")?.attribute("full-path")?;
    let prefix = opf.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
    let package = entry(&mut zip, opf, &mut xml_budget).ok()?;
    let package = xml(&package).ok()?;
    let meta = find(package.root(), "metadata");
    let declared = meta
        .and_then(|m| m.children().find(|n| n.attribute("name") == Some("cover")))
        .and_then(|n| n.attribute("content"));
    let manifest = find(package.root(), "manifest")?;
    let mut candidates: Vec<_> = manifest
        .children()
        .filter_map(|n| {
            let href = n.attribute("href")?;
            let image = n
                .attribute("media-type")
                .unwrap_or("")
                .starts_with("image/");
            let named = n
                .attribute("id")
                .unwrap_or("")
                .to_ascii_lowercase()
                .contains("cover")
                || href.to_ascii_lowercase().contains("cover");
            let rank = if n
                .attribute("properties")
                .unwrap_or("")
                .split_ascii_whitespace()
                .any(|v| v == "cover-image")
            {
                0
            } else if declared.is_some() && n.attribute("id") == declared {
                1
            } else if named && image {
                2
            } else if image {
                4
            } else {
                return None;
            };
            Some((rank, href))
        })
        .collect();
    if let Some(href) = find(package.root(), "guide")
        .and_then(|g| g.children().find(|n| n.attribute("type") == Some("cover")))
        .and_then(|n| n.attribute("href"))
    {
        candidates.push((2, href));
    }
    candidates.sort_by_key(|c| c.0);
    let mut seen = HashSet::new();
    let mut image_budget = 2 * MAX_BYTES;
    for (_, href) in candidates {
        let Ok(path) = resolve(prefix, href) else {
            continue;
        };
        if !seen.insert(path.clone()) {
            continue;
        }
        if seen.len() > 8 {
            break;
        }
        if let Some(pic) = epub_target(&mut zip, &path, &mut image_budget) {
            return Some(pic);
        }
    }
    None
}

fn zip_bytes(zip: &mut Archive, path: &str, budget: &mut usize) -> Option<Vec<u8>> {
    let mut file = zip.by_name(path).ok()?;
    let limit = (*budget).min(MAX_BYTES);
    if file.size() > limit as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    let read = (&mut file).take(limit as u64 + 1).read_to_end(&mut bytes);
    *budget = budget.saturating_sub(bytes.len());
    if read.is_err() || bytes.len() > limit {
        return None;
    }
    Some(bytes)
}
fn epub_target(zip: &mut Archive, path: &str, budget: &mut usize) -> Option<Picture> {
    let bytes = zip_bytes(zip, path, budget)?;
    let ext = FsPath::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(ext.as_str(), "xhtml" | "html" | "svg" | "htm") {
        let doc = xml(std::str::from_utf8(&bytes).ok()?).ok()?;
        let href = doc.descendants().find_map(|n| match n.tag_name().name() {
            "img" => n.attribute("src"),
            "image" => n
                .attribute("href")
                .or_else(|| n.attribute(("http://www.w3.org/1999/xlink", "href"))),
            _ => None,
        })?;
        let target = resolve(path.rsplit_once('/').map(|(p, _)| p).unwrap_or(""), href).ok()?;
        return Picture::decode(zip_bytes(zip, &target, budget)?).ok();
    }
    Picture::decode(bytes).ok()
}

#[derive(Serialize)]
pub struct Cover {
    pub image: Option<String>,
    pub manual: bool,
    pub revision: i64,
    pub pending: bool,
}
pub fn state(db: &Connection, _uid: i64, id: &str) -> Result<Cover> {
    Ok(db.query_row("SELECT coalesce(c.image,s.image),c.image IS NOT NULL,coalesce(c.revision,0),
        b.format IN ('epub','kindle','cbz','comic-dir') AND s.book IS NULL AND c.image IS NULL
        FROM books b LEFT JOIN book_source_covers s ON s.book=b.id LEFT JOIN book_cover_choices c ON c.book=b.id
        AND c.scope=0 WHERE b.id=?1",[id],|r|row_state(r,0))?)
}
pub fn row_state(row: &rusqlite::Row, index: usize) -> rusqlite::Result<Cover> {
    Ok(Cover {
        image: row.get(index)?,
        manual: row.get(index + 1)?,
        revision: row.get(index + 2)?,
        pending: row.get(index + 3)?,
    })
}
fn original(db: &Connection, root: &FsPath, id: &str) -> Result<Option<Picture>> {
    let format: String = db.query_row("SELECT format FROM books WHERE id=?", [id], |r| r.get(0))?;
    if matches!(format.as_str(), "epub" | "kindle") {
        let mut locations = db.prepare("SELECT path FROM locations WHERE book=? ORDER BY path")?;
        for path in locations.query_map([id], |r| r.get::<_, String>(0))? {
            if let Ok(bytes) = read_book(root, &root.join(path?))
                && digest(&bytes) == id
            {
                let bytes = if format == "kindle" {
                    crate::kindle::publication(db, id, &bytes)?
                } else {
                    bytes
                };
                return Ok(epub_picture(&bytes));
            }
        }
        return Err(Error::conflict("原书文件已变化，请重扫书库"));
    }
    let (bytes, _, _) = crate::comic::page_bytes(db, root, id, 0)?;
    Ok(Picture::decode(bytes).ok())
}

#[derive(Deserialize, Default)]
pub struct View {
    version: Option<String>,
    #[serde(default)]
    original: bool,
}
pub async fn get(
    State(store): State<Store>,
    Path(id): Path<String>,
    Query(view): Query<View>,
    headers: HeaderMap,
) -> Result<Response> {
    let key = session(&headers)?;
    load(store, id, view, move |db, id| {
        let uid = user(db, &key)?.id;
        available(db, uid, id)?;
        Ok(uid)
    })
    .await
}

pub(crate) fn public_view(thumbnail: bool) -> View {
    View {
        version: None,
        original: !thumbnail,
    }
}

pub(crate) async fn load<F>(store: Store, id: String, view: View, authorize: F) -> Result<Response>
where
    F: Fn(&Connection, &str) -> Result<i64> + Clone + Send + 'static,
{
    let root = store.books.clone();
    let gate = store.cover_work.clone();
    let (test_access, test_id) = (authorize.clone(), id.clone());
    let pending = store
        .work(move |db| {
            let uid = test_access(db, &test_id)?;
            Ok(state(db, uid, &test_id)?.pending)
        })
        .await?;
    let permit = if pending {
        Some(gate.acquire_owned().await.map_err(Error::internal)?)
    } else {
        None
    };
    store
        .work(move |db| {
            let _permit = permit;
            let uid = authorize(db, &id)?;
            if pending && state(db, uid, &id)?.pending {
                let picture = original(db, &root, &id)?;
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                authorize(&tx, &id)?;
                let image = picture.as_ref().map(|p| digest(&p.original));
                if let (Some(pic), Some(hash)) = (&picture, &image) {
                    pic.insert(&tx, hash)?;
                }
                tx.execute(
                    "INSERT OR IGNORE INTO book_source_covers(book,image) VALUES(?,?)",
                    params![id, image],
                )?;
                tx.commit()?;
            }
            let tx = db.transaction()?;
            let uid = authorize(&tx, &id)?;
            let cover = state(&tx, uid, &id)?;
            let Some(image) = cover.image else {
                return Response::builder()
                    .status(StatusCode::NO_CONTENT)
                    .header(header::CACHE_CONTROL, "private, no-store")
                    .body(Body::empty())
                    .map_err(Error::internal);
            };
            if view.version.as_ref().is_some_and(|v| v != &image) {
                return Err(Error::conflict("封面已更新，请刷新书架"));
            }
            let query = if view.original {
                "SELECT mime,original,id FROM cover_images WHERE id=?"
            } else {
                "SELECT thumb_mime,thumb,thumb_sha FROM cover_images WHERE id=?"
            };
            let (mime, bytes, sha): (String, Vec<u8>, String) =
                tx.query_row(query, [&image], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            Response::builder()
                .header(header::CONTENT_TYPE, mime)
                .header(header::CACHE_CONTROL, "private, no-store")
                .header(
                    header::CONTENT_SECURITY_POLICY,
                    "sandbox; default-src 'none'",
                )
                .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
                .header("x-reader-sha256", sha)
                .header("x-reader-cover", image)
                .body(Body::from(bytes))
                .map_err(Error::internal)
        })
        .await
}

#[derive(Deserialize)]
pub struct Version {
    revision: i64,
}
fn editor(db: &Connection, key: &str, id: &str) -> Result<i64> {
    let actor = user(db, key)?;
    available(db, actor.id, id)?;
    actor.require_admin()?;
    Ok(actor.id)
}
pub async fn replace(
    State(store): State<Store>,
    Path(id): Path<String>,
    Query(v): Query<Version>,
    req: Request,
) -> Result<Json<Cover>> {
    let key = session(req.headers())?;
    let (k, b) = (key.clone(), id.clone());
    store.work(move |db| editor(db, &k, &b).map(|_| ())).await?;
    let gate = store
        .cover_work
        .clone()
        .acquire_owned()
        .await
        .map_err(Error::internal)?;
    let bytes = tokio::time::timeout(
        std::time::Duration::from_secs(45),
        to_bytes(req.into_body(), MAX_BYTES),
    )
    .await
    .map_err(|_| Error(StatusCode::REQUEST_TIMEOUT, "封面传输超时，请重试".into()))?
    .map_err(|_| {
        Error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "封面文件超过 8 MiB 或传输中断".into(),
        )
    })?;
    store
        .work(move |db| {
            let _permit = gate;
            let picture = Picture::decode(bytes.to_vec())?;
            change(db, &key, &id, v.revision, Some(picture))
        })
        .await
}
pub async fn restore(
    State(store): State<Store>,
    Path(id): Path<String>,
    Query(v): Query<Version>,
    headers: HeaderMap,
) -> Result<Json<Cover>> {
    let key = session(&headers)?;
    store
        .work(move |db| change(db, &key, &id, v.revision, None))
        .await
}
fn change(
    db: &mut Connection,
    key: &str,
    id: &str,
    revision: i64,
    picture: Option<Picture>,
) -> Result<Json<Cover>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let uid = editor(&tx, key, id)?;
    let current = state(&tx, uid, id)?;
    let hash = picture.as_ref().map(|p| digest(&p.original));
    let previous = current.image.as_ref().filter(|_| current.manual);
    if revision < 0 || revision > current.revision {
        return Err(Error::conflict("封面版本无效，请刷新"));
    }
    if previous == hash.as_ref() {
        return Ok(Json(current));
    }
    if revision != current.revision {
        return Err(Error::conflict("封面已由其他设备修改，请重新载入后选择"));
    }
    if let (Some(pic), Some(hash)) = (&picture, &hash) {
        pic.insert(&tx, hash)?;
    }
    tx.execute(
        "INSERT INTO book_cover_choices(book,owner,image,revision) VALUES(?,NULL,?,1)
        ON CONFLICT(book,scope) DO UPDATE SET image=excluded.image,revision=revision+1",
        params![id, hash],
    )?;
    if let Some(old) = previous {
        tx.execute("DELETE FROM cover_images WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM book_source_covers WHERE image=?1)
            AND NOT EXISTS(SELECT 1 FROM book_cover_choices WHERE image=?1)",[old])?;
    }
    let saved = state(&tx, uid, id)?;
    tx.commit()?;
    Ok(Json(saved))
}
