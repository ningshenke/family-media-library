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
    book: String,
    label: String,
    number: Option<u32>,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    download: Option<Download>,
}

#[derive(Deserialize)]
pub struct Options {
    offline: Option<u8>,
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
    folder: String,
    chapters: Vec<Chapter>,
}

fn chapter(name: &str, book: String) -> Option<Chapter> {
    let label = Path::new(name).file_stem()?.to_str()?;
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

// Membership comes from shared local paths. Personal progress and shelf records
// keep their existing per-file IDs across folder renames and newly added issues.
pub async fn list(
    State(store): State<Store>,
    Query(options): Query<Options>,
    headers: HeaderMap,
) -> Result<Json<Vec<Series>>> {
    let key = session(&headers)?;
    let books = store.books.clone();
    store.work(move |db| {
        user(db, &key)?;
        let offline = options.offline == Some(1);
        let root = if offline { books.canonicalize().ok() } else { None };
        let mut query = db.prepare("SELECT l.path,l.book,b.format,b.pages FROM shared_locations l JOIN books b ON b.id=l.book WHERE b.format IN ('pdf','cbz') ORDER BY l.path")?;
        let mut groups: BTreeMap<String, Vec<Chapter>> = BTreeMap::new();
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let path: String = row.get(0)?;
            let Some((folder, name)) = path.rsplit_once('/') else { continue };
            if folder == "上传" { continue; }
            if let Some(mut item) = chapter(name, row.get(1)?) {
                if offline {
                    // Size is only an estimate. Don't read/hash whole PDFs for a selection UI.
                    let original_bytes = root.as_ref().and_then(|dir| {
                        let file = dir.join(&path).canonicalize().ok()?;
                        if !file.starts_with(dir) { return None; }
                        let meta = file.metadata().ok()?;
                        meta.is_file().then_some(meta.len())
                    });
                    item.download = Some(Download {format: row.get(2)?, pages: row.get(3)?, original_bytes});
                }
                groups.entry(folder.to_owned()).or_default().push(item);
            }
        }
        let mut series = Vec::new();
        for (folder, mut chapters) in groups {
            if chapters.iter().filter(|c| c.number.is_some()).take(2).count() < 2 { continue; }
            chapters.sort_by(|a,b| a.number.cmp(&b.number).then_with(||crate::comic::natural(&a.label,&b.label)));
            series.push(Series { folder, chapters });
        }
        Ok(Json(series))
    }).await
}
