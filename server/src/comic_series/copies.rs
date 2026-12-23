//! Match the download manifest for this account without reading original
//! files or persisting paths on the device. One lookup per requested book,
//! then one catalogue pass for the whole batch.
use crate::{auth::digest, db::Result};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub(crate) fn describe(
    db: &Connection,
    uid: i64,
    rows: &mut [Value],
    with_guides: bool,
    with_keys: bool,
) -> Result<Vec<Value>> {
    let mut guides = Vec::new();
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
        return Ok(guides);
    }
    // Null means a confirmed standalone file. Omit the field entirely when
    // the original is hidden, unavailable or matches multiple directories.
    for &(index, _) in interested.values() {
        rows[index]["series"] = Value::Null;
    }
    crate::file_organizer::browse(db, uid)?;
    let mut assigned = HashSet::new();
    let mut states = None;
    // Limit optional metadata independently of downloads. An incomplete
    // guide is worse than no guide. Never truncate a work in the middle.
    let mut remaining = 32_768;
    for group in super::groups(db, uid, None, false)? {
        if !group
            .chapters
            .iter()
            .any(|c| interested.contains_key(&c.book))
        {
            continue;
        }
        let key = digest(group.folder.as_bytes());
        if with_guides && group.chapters.len() <= remaining {
            if states.is_none() {
                states = Some(crate::reading_status::comic_states(db, uid)?);
            }
            if let Some(states) = &states {
                guides.push(guide(&group, &key, states, with_keys));
                remaining -= group.chapters.len();
            }
        }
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
    // A file shared by two collections has no unambiguous local binding.
    let keys: HashSet<_> = rows
        .iter()
        .filter_map(|r| r["series"]["key"].as_str())
        .collect();
    guides.retain(|g| g["key"].as_str().is_some_and(|k| keys.contains(k)));
    Ok(guides)
}

// Only send visible issue numbers and one status character per slot. The
// digest binds an eventual download suggestion to the precise ordered IDs.
fn guide(
    group: &super::Series,
    key: &str,
    states: &HashMap<String, char>,
    with_keys: bool,
) -> Value {
    let mut numbers = Vec::with_capacity(group.chapters.len());
    let mut flags = String::with_capacity(group.chapters.len());
    let mut identity = String::new();
    for chapter in &group.chapters {
        numbers.push(chapter.number);
        flags.push(*states.get(&chapter.book).unwrap_or(&'n'));
        if let Some(n) = chapter.number {
            identity.push_str(&n.to_string());
        }
        identity.push(':');
        identity.push_str(&chapter.book);
        identity.push('\n');
    }
    let mut result =
        json!({"key":key,"numbers":numbers,"states":flags,"version":digest(identity.as_bytes())});
    // An offline batch can survive unrelated edits. Bind each visible
    // version to its collection without exposing the source path or ID.
    if with_keys {
        let bindings: Vec<_> = group
            .chapters
            .iter()
            .map(|chapter| digest(format!("{key}:{}", chapter.book).as_bytes()))
            .collect();
        result["bindings"] = json!(bindings);
    }
    result
}
