use crate::{
    auth::{session, user},
    db::{Result, Store},
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};

#[derive(Serialize)]
pub struct Chapter {
    pub(crate) book: String,
    pub(crate) label: String,
    pub(crate) number: Option<u32>,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    download: Option<Download>,
}

#[derive(Deserialize)]
pub struct Options {
    offline: Option<u8>,
    gallery: Option<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Download {
    format: String,
    pages: u32,
    original_bytes: Option<u64>,
}

#[derive(Serialize)]
pub struct Series {
    pub(crate) folder: String,
    pub(crate) chapters: Vec<Chapter>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    jacket: Option<jacket::Jacket>,
    #[serde(skip_serializing_if = "Option::is_none")]
    artwork: Option<Artwork>,
}

// Only the combined offline gallery requests the chosen thumbnail's version.
// The device can refresh one jacket without fetching all the issue details.
#[derive(Serialize)]
struct Artwork {
    book: String,
    cover: crate::covers::Cover,
}

fn chapter(name: &str, book: String, directory: bool) -> Option<Chapter> {
    let label = if directory {
        name
    } else {
        Path::new(name).file_stem()?.to_str()?
    };
    let number = if label == "封面" || label.eq_ignore_ascii_case("cover") {
        None
    } else {
        let tail = label.strip_prefix('第')?;
        let end = tail.find(['话', '話', '回'])?;
        let digits = tail[..end].trim();
        if digits.is_empty() || !digits.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        Some(digits.parse().ok()?)
    };
    Some(Chapter {
        book,
        label: label.to_owned(),
        number,
        download: None,
    })
}

// Personal choices override automatic directory grouping for this account.
// Reading progress and shelf records keep their per-file IDs.
pub async fn list(
    State(store): State<Store>,
    Query(options): Query<Options>,
    headers: HeaderMap,
) -> Result<Json<Vec<Series>>> {
    let key = session(&headers)?;
    let books = store.books.clone();
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            crate::file_organizer::browse(db, uid)?;
            let offline = (options.offline == Some(1)).then_some(books.as_path());
            let gallery = options.gallery == Some(1);
            let mut items = groups(db, uid, offline, gallery)?;
            if gallery {
                jacket::attach(db, uid, &mut items)?;
                if offline.is_some() {
                    for group in &mut items {
                        let selected = group.jacket.as_ref().and_then(|j| j.book.as_ref());
                        // Sorted chapters start with the explicit cover if one exists.
                        let book = selected.unwrap_or(&group.chapters[0].book);
                        group.artwork = Some(Artwork {
                            book: book.clone(),
                            cover: crate::covers::state(db, uid, book)?,
                        });
                    }
                }
            }
            Ok(Json(items))
        })
        .await
}

pub(crate) mod copies;
pub(crate) mod jacket;
pub(crate) mod search;

pub(crate) fn home_gallery(db: &rusqlite::Connection, uid: i64) -> Result<Vec<Series>> {
    let mut series = groups(db, uid, None, true)?;
    jacket::attach(db, uid, &mut series)?;
    Ok(series)
}

impl Series {
    pub(crate) fn members(&self) -> impl Iterator<Item = &str> {
        self.chapters
            .iter()
            .map(|c| c.book.as_str())
            .chain(self.preview.as_deref())
    }

    pub(crate) fn name(&self) -> &str {
        self.folder.rsplit('/').next().unwrap_or_default()
    }
}

// Keep the same ordering as the chapter picker, including covers, numbered
// issues with edited display titles and different folders of the same name.
// Expose only the work title to the client. Each catalog ID appears once.
pub(crate) fn index_for_organizer(db: &rusqlite::Connection, uid: i64) -> Result<()> {
    let mut add = db.prepare("INSERT OR IGNORE INTO organizer_issues VALUES(?,?,?,?)")?;
    for (collection, series) in groups(db, uid, None, false)?.into_iter().enumerate() {
        let title = series.name();
        for (ordinal, ch) in series.chapters.iter().enumerate() {
            add.execute(rusqlite::params![
                ch.book,
                title,
                collection as i64,
                ordinal as i64
            ])?;
        }
    }
    Ok(())
}

fn groups(
    db: &rusqlite::Connection,
    uid: i64,
    offline: Option<&Path>,
    gallery: bool,
) -> Result<Vec<Series>> {
    // Avoid an indexed lookup per location in large text-only libraries.
    let possible: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM books WHERE format IN ('pdf','cbz','comic-dir'))",
        [],
        |row| row.get(0),
    )?;
    if !possible {
        return Ok(Vec::new());
    }
    let root = offline.and_then(|books| books.canonicalize().ok());
    // Relative disk paths cannot start with '/'. This namespace is only
    // used for display/group keys; downloads still use the real location.
    let mut query = db.prepare(
        "SELECT l.path,l.book,b.format,b.pages,i.position,g.id,g.name,b.title
        FROM shared_locations l JOIN books b ON b.id=l.book
        LEFT JOIN personal_issues i ON i.owner=?1 AND i.item=l.book
        LEFT JOIN organizer_groups g ON g.owner=i.owner AND g.id=i.group_id
        WHERE b.format IN ('pdf','cbz','comic-dir') ORDER BY l.path",
    )?;
    let mut assigned = std::collections::HashSet::new();
    let mut groups: BTreeMap<String, Vec<Chapter>> = BTreeMap::new();
    let mut directories = BTreeMap::new();
    let mut archives: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut rows = query.query([uid])?;
    while let Some(row) = rows.next()? {
        let path: String = row.get(0)?;
        let format: String = row.get(2)?;
        let book: String = row.get(1)?;
        let (folder, mut item) = if let Some(number) = row.get::<_, Option<u32>>(4)? {
            // A shared book may have several locations. A member chose
            // the content identity once, not each of its paths.
            if !assigned.insert(book.clone()) {
                continue;
            }
            let key = format!(
                "/个人合集 {}/{}",
                row.get::<_, i64>(5)?,
                row.get::<_, String>(6)?
            );
            let label = format!("第{number}话 · {}", row.get::<_, String>(7)?);
            (
                key,
                Chapter {
                    book,
                    label,
                    number: Some(number),
                    download: None,
                },
            )
        } else {
            if gallery && format == "comic-dir" {
                directories.insert(path.clone(), book.clone());
            }
            let Some((folder, name)) = path.rsplit_once('/') else {
                continue;
            };
            if folder == "上传" {
                continue;
            }
            let Some(item) = chapter(name, book, format == "comic-dir") else {
                continue;
            };
            if gallery && format == "cbz" {
                archives
                    .entry(folder.to_owned())
                    .or_default()
                    .push(name.to_owned());
            }
            (folder.to_owned(), item)
        };
        if offline.is_some() {
            // Size is only an estimate. Don't read/hash whole PDFs for a selection UI.
            let original_bytes = root
                .as_ref()
                .filter(|_| format != "comic-dir")
                .and_then(|dir| {
                    let file = dir.join(&path).canonicalize().ok()?;
                    if !file.starts_with(dir) {
                        return None;
                    }
                    let meta = file.metadata().ok()?;
                    meta.is_file().then_some(meta.len())
                });
            item.download = Some(Download {
                format,
                pages: row.get(3)?,
                original_bytes,
            });
        }
        groups.entry(folder).or_default().push(item);
    }
    let mut series = Vec::new();
    // A CBZ-only folder also has a legacy directory book made of the first
    // image from each archive. Fold it only on an exact path set match.
    let mut pages =
        db.prepare("SELECT file,entry IS NOT NULL FROM comic_pages WHERE book=? ORDER BY file")?;
    for (folder, mut chapters) in groups {
        if !folder.starts_with('/')
            && chapters
                .iter()
                .filter(|c| c.number.is_some())
                .take(2)
                .count()
                < 2
        {
            continue;
        }
        chapters.sort_by(|a, b| {
            a.number
                .cmp(&b.number)
                .then_with(|| crate::comic::natural(&a.label, &b.label))
        });
        let preview = match (directories.get(&folder), archives.get(&folder)) {
            (Some(id), Some(names)) if names.len() == chapters.len() => {
                let files = pages
                    .query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                (files.len() == names.len()
                    && files
                        .iter()
                        .zip(names)
                        .all(|((file, entry), name)| *entry && file == name))
                .then(|| id.clone())
            }
            _ => None,
        };
        series.push(Series {
            folder,
            chapters,
            preview,
            jacket: None,
            artwork: None,
        });
    }
    Ok(series)
}
