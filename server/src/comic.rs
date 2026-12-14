use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
    format::{Book, Page},
};
use axum::{
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use rusqlite::{OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering,
    fs::{self, File},
    io::{self, Read},
    path::{Path as FsPath, PathBuf},
};
use zip::ZipArchive;

pub const ARCHIVE_LIMIT: usize = 1024 * 1024 * 1024;
const IMAGE_LIMIT: u64 = 32 * 1024 * 1024;
const MAX_PAGES: usize = 5000;
const EXPANDED_LIMIT: u64 = 2 * 1024 * 1024 * 1024;
#[derive(Debug)]
pub struct Image {
    pub file: String,
    pub entry: Option<String>,
    pub mime: &'static str,
    pub sha: String,
}
fn bad_archive(_: zip::result::ZipError) -> Error {
    Error::bad("无法读取漫画压缩包或其图页")
}
fn image_type(name: &str) -> Option<&'static str> {
    match FsPath::new(name)
        .extension()?
        .to_str()?
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" | "jpe" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}
fn image_bytes(reader: impl Read, size: u64, mime: &str) -> Result<Vec<u8>> {
    if size == 0 || size > IMAGE_LIMIT {
        return Err(Error::bad("漫画单页须在 32 MiB 以内"));
    }
    let mut bytes = Vec::new();
    reader
        .take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Error::bad("漫画图页不完整"))?;
    let recognized = match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "image/bmp" => bytes.starts_with(b"BM"),
        "image/avif" => {
            bytes.get(4..8) == Some(b"ftyp")
                && bytes.get(8..).is_some_and(|b| {
                    b.chunks_exact(4)
                        .take(12)
                        .any(|v| v == b"avif" || v == b"avis")
                })
        }
        _ => false,
    };
    if bytes.len() as u64 != size || !recognized {
        return Err(Error::bad("漫画图页内容与文件类型不符"));
    }
    Ok(bytes)
}
pub(crate) fn natural(a: &str, b: &str) -> Ordering {
    let (mut x, mut y) = (a.as_bytes(), b.as_bytes());
    while let (Some(&u), Some(&v)) = (x.first(), y.first()) {
        if u.is_ascii_digit() && v.is_ascii_digit() {
            let xn = x.iter().take_while(|c| c.is_ascii_digit()).count();
            let yn = y.iter().take_while(|c| c.is_ascii_digit()).count();
            let digits = |z: &[u8]| z.iter().position(|c| *c != b'0').unwrap_or(z.len());
            let m = &x[digits(&x[..xn])..xn];
            let n = &y[digits(&y[..yn])..yn];
            let cmp = m.len().cmp(&n.len()).then_with(|| m.cmp(n));
            if cmp != Ordering::Equal {
                return cmp;
            }
            x = &x[xn..];
            y = &y[yn..];
        } else {
            let cmp = u.to_ascii_lowercase().cmp(&v.to_ascii_lowercase());
            if cmp != Ordering::Equal {
                return cmp;
            }
            x = &x[1..];
            y = &y[1..];
        }
    }
    x.len().cmp(&y.len()).then_with(|| a.cmp(b))
}
fn archive_names(zip: &ZipArchive<File>) -> Result<Vec<String>> {
    if zip.len() > 16000 {
        return Err(Error::bad("漫画压缩包条目过多"));
    }
    let mut names: Vec<_> = zip
        .file_names()
        .filter(|name| {
            image_type(name).is_some()
                && name.len() <= 1024
                && !name.contains(['\\', '\0', ':'])
                && name
                    .split('/')
                    .all(|p| !p.is_empty() && !p.starts_with('.') && p != "__MACOSX")
        })
        .map(str::to_owned)
        .collect();
    if names.is_empty() || names.len() > MAX_PAGES {
        return Err(Error::bad("漫画压缩包需要有 1 至 5000 个支持的图页"));
    }
    names.sort_unstable_by(|a, b| natural(a, b));
    Ok(names)
}
fn open_zip(path: &FsPath) -> Result<ZipArchive<File>> {
    let file = File::open(path)?;
    if file.metadata()?.len() > ARCHIVE_LIMIT as u64 {
        return Err(Error::bad("漫画压缩包超过 1 GiB"));
    }
    ZipArchive::new(file).map_err(bad_archive)
}
fn zipped_page(zip: &mut ZipArchive<File>, name: &str, mime: &str) -> Result<Vec<u8>> {
    let file = zip.by_name(name).map_err(bad_archive)?;
    let size = file.size();
    image_bytes(file, size, mime)
}
fn new_book(title: String) -> Book {
    Book {
        publication_order: vec![],
        publication_nav: vec![],
        kindle: None,
        metadata: Default::default(),
        title,
        pdf: None,
        pages: vec![],
        comic: vec![],
    }
}
fn add_page(book: &mut Book, image: Image, heading: Option<String>) -> Result<()> {
    if book.pages.len() >= MAX_PAGES {
        return Err(Error::bad("单本漫画超过 5000 页"));
    }
    book.pages.push(Page {
        heading,
        body: String::new(),
    });
    book.comic.push(image);
    Ok(())
}
pub fn archive(path: &FsPath) -> Result<Book> {
    let mut zip = open_zip(path)?;
    let mut book = new_book(
        path.file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
    );
    let mut group = None;
    let mut expanded = 0;
    for name in archive_names(&zip)? {
        let mime = image_type(&name).unwrap();
        let bytes = zipped_page(&mut zip, &name, mime)?;
        expanded += bytes.len() as u64;
        if expanded > EXPANDED_LIMIT {
            return Err(Error::bad("漫画图页展开超过 2 GiB"));
        }
        let volume = name.rsplit_once('/').map(|(v, _)| v).unwrap_or("正文");
        let heading = (group.as_deref() != Some(volume)).then(|| volume.to_owned());
        group = Some(volume.to_owned());
        add_page(
            &mut book,
            Image {
                file: String::new(),
                entry: Some(name),
                mime,
                sha: digest(&bytes),
            },
            heading,
        )?;
    }
    Ok(book)
}
pub fn file_digest(path: &FsPath) -> Result<String> {
    let file = File::open(path)?;
    let mut sha = Sha256::new();
    if file.metadata()?.len() > ARCHIVE_LIMIT as u64
        || io::copy(&mut file.take(ARCHIVE_LIMIT as u64 + 1), &mut sha)? > ARCHIVE_LIMIT as u64
    {
        return Err(Error::bad("漫画压缩包超过 1 GiB"));
    }
    Ok(hex::encode(sha.finalize()))
}

#[derive(Default)]
struct Contents {
    pages: Vec<String>,
    dirs: Vec<String>,
    other_book: bool,
}
fn contents(path: &FsPath) -> Result<Contents> {
    let mut found = Contents::default();
    for item in fs::read_dir(path)? {
        let item = item?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') || name == "__MACOSX" {
            continue;
        }
        let ty = item.file_type()?;
        if ty.is_dir() {
            found.dirs.push(name)
        } else if ty.is_file() {
            if image_type(&name).is_some() || crate::format::format(&name) == Some("cbz") {
                found.pages.push(name)
            } else if crate::format::format(&name).is_some()
                || ["mobi", "azw", "azw3", "cbr"].iter().any(|e| {
                    FsPath::new(&name)
                        .extension()
                        .is_some_and(|s| s.eq_ignore_ascii_case(e))
                })
            {
                found.other_book = true
            }
        }
    }
    found.pages.sort_by(|a, b| natural(a, b));
    found.dirs.sort_by(|a, b| natural(a, b));
    Ok(found)
}
type DirectoryBook = (String, Book, Vec<PathBuf>);

fn directory_id<'a>(pages: impl Iterator<Item = (&'a str, &'a str)>) -> String {
    let mut identity = Sha256::new();
    identity.update(b"reader-rs:comic-directory:v1\0");
    for (relative, sha) in pages {
        identity.update((relative.len() as u64).to_be_bytes());
        identity.update(relative.as_bytes());
        identity.update(sha.as_bytes());
    }
    format!("dir-{}", hex::encode(identity.finalize()))
}

// Two previously independent image books can look like volumes of a new book
// after a household member moves them into one directory outside the service.
pub(crate) fn scan_directory(
    root: &FsPath,
    path: &FsPath,
    separate: &mut std::collections::HashSet<PathBuf>,
    known: &std::collections::HashSet<String>,
) -> Result<Option<DirectoryBook>> {
    let parsed = directory(root, path, separate)?;
    let Some((id, book, children)) = &parsed else {
        return Ok(None);
    };
    if known.is_empty() || children.is_empty() || known.contains(id) {
        return Ok(parsed);
    }
    let mut recovered = false;
    for volume in book
        .comic
        .chunk_by(|a, b| a.file.split_once('/').map(|p| p.0) == b.file.split_once('/').map(|p| p.0))
    {
        let Some((name, _)) = volume[0].file.split_once('/') else {
            continue;
        };
        if volume.len() < 2 || volume.iter().any(|page| page.entry.is_some()) {
            continue;
        }
        let digest = directory_id(volume.iter().filter_map(|page| {
            let (_, file) = page.file.split_once('/')?;
            Some((file, page.sha.as_str()))
        }));
        if known.contains(&digest) {
            recovered |= separate.insert(path.join(name));
        }
    }
    if recovered {
        directory(root, path, separate)
    } else {
        Ok(parsed)
    }
}
pub fn directory(
    root: &FsPath,
    path: &FsPath,
    separate: &std::collections::HashSet<PathBuf>,
) -> Result<Option<DirectoryBook>> {
    let local = contents(path)?;
    if local.other_book {
        return Ok(None);
    }
    let mut volumes = vec![];
    for child in local.dirs {
        if separate.contains(&path.join(&child)) {
            continue;
        }
        let sub = contents(&path.join(&child))?;
        if !sub.other_book && !sub.pages.is_empty() && sub.dirs.is_empty() {
            volumes.push((child, sub.pages));
        }
    }
    if (volumes.is_empty() && local.pages.len() < 2)
        || (volumes.len() == 1 && local.pages.is_empty())
    {
        return Ok(None);
    }
    let title = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let mut claimed = vec![];
    let mut book = new_book(title);
    if !local.pages.is_empty() {
        volumes.insert(0, (String::new(), local.pages))
    }
    for (volume, pages) in volumes {
        if !volume.is_empty() {
            claimed.push(path.join(&volume))
        }
        for (number, name) in pages.into_iter().enumerate() {
            let relative = if volume.is_empty() {
                name
            } else {
                format!("{volume}/{name}")
            };
            let actual = path.join(&relative).canonicalize()?;
            if !actual.starts_with(root) {
                return Err(Error::bad("漫画图页不在书库内"));
            }
            let (entry, mime, bytes) = if let Some(mime) = image_type(&relative) {
                let f = File::open(actual)?;
                let len = f.metadata()?.len();
                (None, mime, image_bytes(f, len, mime)?)
            } else {
                let mut zip = open_zip(&actual)?;
                let entry = archive_names(&zip)?.into_iter().next().unwrap();
                let mime = image_type(&entry).unwrap();
                let bytes = zipped_page(&mut zip, &entry, mime)?;
                (Some(entry), mime, bytes)
            };
            let sha = digest(&bytes);
            let heading = (number == 0).then(|| {
                if volume.is_empty() {
                    "正文".into()
                } else {
                    volume.clone()
                }
            });
            add_page(
                &mut book,
                Image {
                    file: relative,
                    entry,
                    mime,
                    sha,
                },
                heading,
            )?;
        }
    }
    Ok(Some((
        directory_id(
            book.comic
                .iter()
                .map(|page| (page.file.as_str(), page.sha.as_str())),
        ),
        book,
        claimed,
    )))
}
pub async fn image(
    State(store): State<Store>,
    Path((id, page)): Path<(String, u32)>,
    headers: HeaderMap,
) -> Result<Response> {
    let key = session(&headers)?;
    let root = store.books.clone();
    let gate = store.comic_reads.clone();
    let (bytes, mime, sha) = store
        .work(move |db| {
            crate::library::available(db, user(db, &key)?.id, &id)?;
            let _permit = gate.try_acquire().map_err(|_| {
                Error(
                    StatusCode::TOO_MANY_REQUESTS,
                    "漫画图页正在读取，请稍后重试".into(),
                )
            })?;
            page_bytes(db, &root, &id, page)
        })
        .await?;
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header("x-reader-sha256", sha)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Body::from(bytes))
        .map_err(Error::internal)
}

/// A preview never opens a book or updates progress. Bound decoding separately
/// so that a grid of previews cannot use the four full-page read permits.
pub async fn thumbnail(
    State(store): State<Store>,
    Path((id, page)): Path<(String, u32)>,
    headers: HeaderMap,
) -> Result<Response> {
    let key = session(&headers)?;
    let root = store.books.clone();
    let gate = store.comic_previews.clone();
    let (mime, bytes) = store
        .work(move |db| {
            crate::library::available(db, user(db, &key)?.id, &id)?;
            let _permit = gate.try_acquire().map_err(|_| {
                Error(
                    StatusCode::TOO_MANY_REQUESTS,
                    "图页预览繁忙，请稍后重试".into(),
                )
            })?;
            let (bytes, _, _) = page_bytes(db, &root, &id, page)?;
            crate::covers::comic_thumbnail(bytes)
        })
        .await?;
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Body::from(bytes))
        .map_err(Error::internal)
}

pub(crate) fn page_bytes(
    db: &rusqlite::Connection,
    root: &FsPath,
    id: &str,
    page: u32,
) -> Result<(Vec<u8>, String, String)> {
    let missing = || {
        Error(
            StatusCode::NOT_FOUND,
            "漫画图页不可用或已变化，请重扫书库".into(),
        )
    };
    let (file, entry, mime, sha): (String, Option<String>, String, String) = db
        .query_row(
            "SELECT file,entry,mime,sha256 FROM comic_pages WHERE book=? AND page=?",
            params![id, page],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or_else(missing)?;
    let mut q = db.prepare("SELECT path FROM locations WHERE book=? ORDER BY path")?;
    for location in q.query_map([id], |r| r.get::<_, String>(0))? {
        let mut path = root.join(location?);
        if !file.is_empty() {
            path.push(&file)
        }
        let Ok(path) = path.canonicalize() else {
            continue;
        };
        if !path.starts_with(root) {
            continue;
        }
        let load = || -> Result<Vec<u8>> {
            if let Some(entry) = &entry {
                let mut zip = open_zip(&path)?;
                // Directory identity follows the selected picture. Repacking a
                // nested archive may rename that picture without changing it.
                if !file.is_empty() {
                    let first = archive_names(&zip)?.into_iter().next().unwrap();
                    return zipped_page(&mut zip, &first, &mime);
                }
                return zipped_page(&mut zip, entry, &mime);
            }
            let f = File::open(path)?;
            let len = f.metadata()?.len();
            image_bytes(f, len, &mime)
        };
        if let Ok(bytes) = load()
            && digest(&bytes) == sha
        {
            return Ok((bytes, mime, sha));
        }
    }
    Err(missing())
}
