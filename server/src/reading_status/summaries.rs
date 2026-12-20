//! A home card needs exact positions, totals and nearby shortcuts. Keep real
//! chapter IDs for those actions. Expand a single work before using a complete
//! directory, never pass a shortened chapter list to a reader or batch edit.
use super::{CATALOG, effective_mark};
use crate::{
    comic_series::{Series, home_gallery},
    db::{Error, Result},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub(super) const LIMIT: usize = 72;

fn changed() -> Error {
    Error::conflict("漫画目录或书架已变化，请刷新首页后重试。")
}

pub(super) fn directory(db: &Connection, uid: i64, id: &str) -> Result<Series> {
    let groups = home_gallery(db, uid)?;
    let mut matches = groups
        .into_iter()
        .filter(|g| g.chapters.iter().any(|c| c.book == id));
    let group = matches.next().ok_or_else(changed)?;
    if matches.next().is_some() {
        return Err(changed());
    }
    db.execute_batch("CREATE TEMP TABLE home_books(id TEXT PRIMARY KEY) WITHOUT ROWID")?;
    let mut add = db.prepare("INSERT OR IGNORE INTO home_books VALUES(?)")?;
    for member in group.members() {
        add.execute([member])?;
    }
    Ok(group)
}

// This token detects stale chapter indices and shelf subsets. Authorization
// always comes from the current account's filtered catalog, never the token.
fn revision(group: &Value, membership: impl Iterator<Item = bool>) -> Result<String> {
    let mut hash = Sha256::new();
    hash.update(serde_json::to_vec(group).map_err(Error::internal)?);
    for shelved in membership {
        hash.update([u8::from(shelved)]);
    }
    Ok(hex::encode(hash.finalize()))
}

fn index(books: &[Value]) -> HashMap<&str, usize> {
    books
        .iter()
        .enumerate()
        .filter_map(|(i, b)| Some((b["id"].as_str()?, i)))
        .collect()
}

pub(super) fn check(group: &Value, books: &[Value], expected: Option<&str>) -> Result<()> {
    let ids = index(books);
    let rows = group["chapters"]
        .as_array()
        .ok_or_else(changed)?
        .iter()
        .map(|c| ids.get(c["book"].as_str()?).map(|&i| &books[i]))
        .collect::<Option<Vec<_>>>()
        .ok_or_else(changed)?;
    if Some(revision(group, rows.iter().map(|b| b["onShelf"] == true))?.as_str()) != expected {
        return Err(changed());
    }
    Ok(())
}

// Captured in title/ID order to match the Home history. The full record
// (cover, metadata, saved layout, etc.) is only needed for retained items.
struct Record {
    catalog: usize,
    arrival: i64,
    pages: u32,
    started: bool,
    time: i64,
    shelved: bool,
    marked_finished: bool,
    finished: bool,
    reading: bool,
}

fn home_index(db: &Connection, uid: i64) -> Result<HashMap<String, Record>> {
    // Keep the extra progress, mark and span reads off the entire catalogue.
    // A single long series can share a library with thousands of novels.
    let fraction = progress_fraction!();
    let mut query = db.prepare(&format!(
        "{CATALOG}
         SELECT b.id,b.pages,p.page,s.book IS NOT NULL,m.mark,{fraction},
            CASE WHEN v.opened_at IS NULL THEN p.updated_at
                 ELSE MAX(v.opened_at,COALESCE(p.updated_at,0)) END,
            (SELECT rowid FROM books WHERE id=b.id)
         FROM catalog b
         LEFT JOIN shelf s ON s.book=b.id AND s.user_id=?1
         LEFT JOIN shelf_marks m ON m.book=b.id AND m.user_id=?1
         LEFT JOIN progress p ON p.book=b.id AND p.user_id=?1
         LEFT JOIN book_last_opened v ON v.book=b.id AND v.user_id=?1
         LEFT JOIN reading_spans w ON w.book=b.id AND w.page=p.page
         WHERE b.id IN (SELECT id FROM temp.home_books)
           AND EXISTS (SELECT 1 FROM book_access WHERE book=b.id AND owner IN(0,?1))
         ORDER BY b.title,b.id"
    ))?;
    let mut records = query.query([uid])?;
    let mut index = HashMap::new();
    while let Some(r) = records.next()? {
        let page: Option<i64> = r.get(2)?;
        let shelved = r.get(3)?;
        let mark: Option<String> = r.get(4)?;
        let mark = mark.as_deref();
        let marked_finished = mark == Some("finished");
        index.insert(
            r.get(0)?,
            Record {
                catalog: index.len(),
                arrival: r.get(7)?,
                pages: r.get(1)?,
                started: page.is_some(),
                time: r.get::<_, Option<i64>>(6)?.unwrap_or_default(),
                shelved,
                marked_finished,
                finished: marked_finished
                    || effective_mark(shelved, mark, r.get(5)?, page) == Some("finished"),
                reading: mark == Some("reading"),
            },
        );
    }
    Ok(index)
}

fn latest(rows: &[&Record], numbers: &[Option<u64>], shelf: bool) -> Option<usize> {
    // Match comicSeries.latest, including ties with a separately read cover.
    let eligible = (0..rows.len()).filter(|&i| !shelf || rows[i].shelved);
    let start = eligible
        .clone()
        .find(|&i| numbers[i].is_some())
        .or_else(|| eligible.clone().next())?;
    Some(eligible.fold(start, |best, i| {
        if rows[i].started && (!rows[best].started || rows[i].time > rows[best].time) {
            i
        } else {
            best
        }
    }))
}

pub(super) fn project(db: &Connection, uid: i64, result: &mut Value) -> Result<Vec<usize>> {
    let groups = result["series"].as_array().ok_or_else(changed)?;
    let length = |g: &Value| g["chapters"].as_array().map_or(0, Vec::len);
    if !groups.iter().any(|g| length(g) > LIMIT) {
        return Ok(Vec::new());
    }
    let index = home_index(db, uid)?;
    let mut ranks = Vec::new();
    // The single-series landing page is itself a directory with offline
    // ranges, so retain it. Shared file identities need explicit choices.
    if groups.len() == 1
        && index.len() <= length(&groups[0]) + usize::from(groups[0].get("preview").is_some())
    {
        return Ok(ranks);
    }
    let mut seen = HashSet::new();
    let mut shared = HashSet::new();
    for g in groups {
        for id in g["chapters"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| c["book"].as_str())
            .chain(g["preview"].as_str())
        {
            if !seen.insert(id.to_owned()) {
                shared.insert(id.to_owned());
            }
        }
    }
    let (pin, hide) = crate::home_layout::load(db, uid)?.1.reading_priority()?;
    let mut priority = HashSet::new();
    for list in [pin, hide] {
        priority.extend(serde_json::from_str::<Vec<String>>(&list).map_err(Error::internal)?);
    }
    let mut remove = HashSet::new();
    let mut windows = HashMap::new();
    let small = result["shelfWindow"].is_null();
    for group in result["series"].as_array_mut().unwrap() {
        if length(group) <= LIMIT {
            continue;
        }
        let chapters = group["chapters"].as_array().unwrap();
        let Some(rows) = chapters
            .iter()
            .map(|c| {
                let id = c["book"].as_str()?;
                if shared.contains(id) {
                    return None;
                }
                index.get(id)
            })
            .collect::<Option<Vec<_>>>()
        else {
            continue;
        };
        let numbers: Vec<_> = chapters.iter().map(|c| c["number"].as_u64()).collect();
        let unique: HashSet<_> = numbers.iter().collect();
        if unique.len() != numbers.len() {
            continue;
        }
        let mut keep = HashSet::from([0, rows.len() - 1]);
        let mut before = Vec::new();
        let (mut pages, mut count, mut on_shelf, mut completed) = (0u64, 0, 0, 0);
        let mut furthest = None;
        let mut unread = Vec::new();
        let mut recent = Vec::new();
        let mut history = 0;
        let mut missing = false;
        for (i, b) in rows.iter().enumerate() {
            let id = chapters[i]["book"].as_str().unwrap();
            let shelf = b.shelved;
            if priority.contains(id) || group["jacket"]["book"] == id || (small && shelf) {
                keep.insert(i);
            }
            if b.started {
                history += 1;
                if !b.marked_finished {
                    recent.push(i);
                }
            }
            before.push(pages);
            let Some(n) = numbers[i] else {
                keep.insert(i);
                continue;
            };
            if count == 0 || (!shelf && !missing) {
                keep.insert(i);
            }
            missing |= !shelf;
            count += 1;
            on_shelf += usize::from(shelf);
            pages += u64::from(b.pages);
            completed += usize::from(b.finished);
            if b.started || b.finished {
                furthest = Some(n);
            } else if !b.reading {
                unread.push(i);
            }
        }
        keep.extend(latest(&rows, &numbers, false));
        keep.extend(latest(&rows, &numbers, true));
        keep.extend(
            rows.iter()
                .enumerate()
                .max_by_key(|(_, b)| b.arrival)
                .map(|(i, _)| i),
        );
        // The banner breaks time ties in catalog order, unlike the picker.
        recent.sort_by_key(|&i| (std::cmp::Reverse(rows[i].time), rows[i].catalog));
        // The Recent dialog remains available even when the two most
        // recent reads are far apart and belong to this one series.
        keep.extend(recent.iter().take(2).copied());
        if let Some(&at) = recent.first() {
            // Keep the last five issues for the local run, plus a saved
            // batch starting here and the following five download choices.
            keep.extend(at.saturating_sub(5)..(at + 10).min(rows.len()));
        }
        let gaps = |shelf: bool| {
            let mut misses = unread
                .iter()
                .copied()
                .filter(|&i| numbers[i] < furthest && (!shelf || rows[i].shelved));
            let first = misses.next();
            json!({"count":usize::from(first.is_some())+misses.count(),"first":first})
        };
        if keep.len() >= rows.len() {
            continue;
        }
        let summary = json!({"revision":revision(group,rows.iter().map(|b|b.shelved))?,"count":count,"pages":pages,
            "onShelf":on_shelf,"history":history,"completed":completed,"furthest":furthest,
            "gaps":gaps(false),"shelfGaps":gaps(true)});
        let mut compact = Vec::new();
        let mut subset = Vec::new();
        for (slot, chapter) in chapters.iter().enumerate() {
            if !keep.contains(&slot) {
                remove.insert(rows[slot].catalog);
                continue;
            }
            if rows[slot].shelved {
                subset.push(compact.len());
            }
            let mut entry = chapter.clone();
            entry["slot"] = json!(slot);
            entry["before"] = json!(before[slot]);
            compact.push(entry);
        }
        windows.insert(
            format!("series/{}", group["folder"].as_str().unwrap()),
            subset,
        );
        group["summary"] = summary;
        group["chapters"] = Value::Array(compact);
    }
    if !remove.is_empty() {
        if let Some(rows) = result
            .get_mut("shelfWindow")
            .and_then(|w| w.get_mut("rows"))
            .and_then(Value::as_array_mut)
        {
            for row in rows {
                if row.get("subset").is_some()
                    && let Some(subset) = row["key"].as_str().and_then(|key| windows.get(key))
                {
                    row["subset"] = json!(subset);
                }
            }
        }
        // The window function in BOOKS now sees a smaller set. Map its
        // row numbers back to the original arrival ranks, including omitted
        // issues, so old and new clients see identical libraryOrder values.
        let mut selected: Vec<_> = index.into_iter().collect();
        selected.sort_unstable_by_key(|(_, record)| record.arrival);
        db.execute("DELETE FROM temp.home_books", [])?;
        let mut add = db.prepare("INSERT INTO temp.home_books VALUES (?)")?;
        for (position, (id, record)) in selected.into_iter().enumerate() {
            if !remove.contains(&record.catalog) {
                add.execute([id])?;
                ranks.push(position + 1);
            }
        }
        result["historyPartial"] = json!(true);
        result["summarized"] = json!(true);
    }
    Ok(ranks)
}
