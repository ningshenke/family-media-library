//! Match the download manifest for this account without reading original
//! files or persisting paths on the device. One lookup per requested book,
//! then one catalogue pass for the whole batch.
use crate::{auth::digest, db::Result};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub(crate) fn describe(db: &Connection, uid: i64, rows: &mut [Value]) -> Result<()> {
    let mut interested = HashMap::new();
    let mut query = db.prepare(
        "SELECT b.pages FROM books b
         WHERE b.id=? AND b.format IN ('pdf','cbz','comic-dir')
         AND EXISTS (SELECT 1 FROM shared_locations l WHERE l.book=b.id)",
    )?;
    for (index, row) in rows.iter().enumerate() {
        if row["kind"] == "books"
            && row["hidden"] == false
            && let Some(id) = row["id"].as_str()
            && let Some(pages) = query.query_row([id], |r| r.get::<_, u32>(0)).optional()?
        {
            interested.insert(id.to_owned(), (index, pages));
        }
    }
    if interested.is_empty() {
        return Ok(());
    }
    // Null means a confirmed standalone file. Omit the field entirely when
    // the original is hidden, unavailable or matches multiple directories.
    for &(index, _) in interested.values() {
        rows[index]["series"] = Value::Null;
    }
    crate::file_organizer::browse(db, uid)?;
    let mut assigned = HashSet::new();
    for group in super::groups(db, uid, None, false)? {
        if !group
            .chapters
            .iter()
            .any(|c| interested.contains_key(&c.book))
        {
            continue;
        }
        let key = digest(group.folder.as_bytes());
        let mut counts = HashMap::new();
        for chapter in &group.chapters {
            *counts.entry(chapter.number).or_insert(0usize) += 1;
        }
        let total = group.chapters.len() - counts.get(&None).copied().unwrap_or(0);
        let distinct = counts.len() - usize::from(counts.contains_key(&None));
        let mut copies = HashMap::new();
        for (order, chapter) in group.chapters.iter().enumerate() {
            let rank = copies.entry(chapter.number).or_insert(0usize);
            *rank += 1;
            let Some(&(index, pages)) = interested.get(&chapter.book) else {
                continue;
            };
            if !assigned.insert(chapter.book.clone()) {
                if let Some(item) = rows[index].as_object_mut() {
                    item.remove("series");
                }
                continue;
            }
            let unique = counts[&chapter.number] == 1;
            let mut descriptor = json!({
                "title":group.name(), "key":key, "total":total, "distinct":distinct,
                "number":chapter.number, "label":chapter.label, "order":order,
                "pages":pages, "unique":unique
            });
            if !unique {
                descriptor["copy"] = json!(*rank);
            }
            if order > 0 {
                descriptor["prev"] = json!(group.chapters[order - 1].book);
            }
            if let Some(next) = group.chapters.get(order + 1) {
                descriptor["next"] = json!(next.book);
                descriptor["nextNumber"] = json!(next.number);
                descriptor["nextUnique"] = json!(counts[&next.number] == 1);
            }
            rows[index]["series"] = descriptor;
        }
    }
    Ok(())
}
