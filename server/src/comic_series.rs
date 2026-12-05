use crate::{
    auth::{session, user},
    db::{Result, Store},
};
use axum::{Json, extract::State, http::HeaderMap};
use serde::Serialize;
use std::{collections::BTreeMap, path::Path};

#[derive(Serialize)]
pub struct Chapter {
    book: String,
    label: String,
    number: Option<u32>,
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
    })
}

// Membership comes from shared local paths. Personal progress and shelf records
// keep their existing per-file IDs across folder renames and newly added issues.
pub async fn list(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Vec<Series>>> {
    let key = session(&headers)?;
    store.work(move |db| {
        user(db, &key)?;
        let mut query = db.prepare("SELECT l.path,l.book FROM shared_locations l JOIN books b ON b.id=l.book WHERE b.format IN ('pdf','cbz') ORDER BY l.path")?;
        let mut groups: BTreeMap<String, Vec<Chapter>> = BTreeMap::new();
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let path: String = row.get(0)?;
            let Some((folder, name)) = path.rsplit_once('/') else { continue };
            if folder == "上传" { continue; }
            if let Some(item) = chapter(name, row.get(1)?) {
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
