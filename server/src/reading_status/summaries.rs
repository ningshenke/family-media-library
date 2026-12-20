//! A home card needs exact positions, totals and nearby shortcuts. Keep real
//! chapter IDs for those actions. Expand a single work before using a complete
//! directory, never pass a shortened chapter list to a reader or batch edit.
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
fn revision(group: &Value, rows: &[&Value]) -> Result<String> {
    let mut hash = Sha256::new();
    hash.update(serde_json::to_vec(group).map_err(Error::internal)?);
    for b in rows {
        hash.update([u8::from(b["onShelf"] == true)]);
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
    if Some(revision(group, &rows)?.as_str()) != expected {
        return Err(changed());
    }
    Ok(())
}

fn read(book: &Value) -> bool {
    !book["page"].is_null()
}
fn time(book: &Value) -> i64 {
    book["shelf"]["lastReadAt"].as_i64().unwrap_or_default()
}

fn latest(rows: &[&Value], numbers: &[Option<u64>], shelf: bool) -> Option<usize> {
    // Match comicSeries.latest, including ties with a separately read cover.
    let eligible = (0..rows.len()).filter(|&i| !shelf || rows[i]["onShelf"] == true);
    let start = eligible
        .clone()
        .find(|&i| numbers[i].is_some())
        .or_else(|| eligible.clone().next())?;
    Some(eligible.fold(start, |best, i| {
        if read(rows[i]) && (!read(rows[best]) || time(rows[i]) > time(rows[best])) {
            i
        } else {
            best
        }
    }))
}

pub(super) fn project(
    db: &Connection,
    uid: i64,
    result: &mut Value,
    books: &mut Vec<Value>,
) -> Result<()> {
    let groups = result["series"].as_array().ok_or_else(changed)?;
    let length = |g: &Value| g["chapters"].as_array().map_or(0, Vec::len);
    if !groups.iter().any(|g| length(g) > LIMIT) {
        return Ok(());
    }
    // The single-series landing page is itself a directory with offline
    // ranges, so retain it. Shared file identities need explicit choices.
    if groups.len() == 1
        && books.len() <= length(&groups[0]) + usize::from(groups[0].get("preview").is_some())
    {
        return Ok(());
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
    let ids = index(books);
    let mut remove = HashSet::new();
    let mut windows = HashMap::new();
    let small = result["shelfWindow"].is_null();
    for group in result["series"].as_array_mut().unwrap() {
        if length(group) <= LIMIT {
            continue;
        }
        let chapters = group["chapters"].as_array().unwrap();
        let Some(indices) = chapters
            .iter()
            .map(|c| {
                let id = c["book"].as_str()?;
                if shared.contains(id) {
                    return None;
                }
                ids.get(id).copied()
            })
            .collect::<Option<Vec<_>>>()
        else {
            continue;
        };
        let rows: Vec<_> = indices.iter().map(|&i| &books[i]).collect();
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
            let id = b["id"].as_str().unwrap();
            let shelf = b["onShelf"] == true;
            if priority.contains(id) || group["jacket"]["book"] == id || (small && shelf) {
                keep.insert(i);
            }
            let mark = &b["shelf"]["mark"];
            if read(b) {
                history += 1;
                if mark != "finished" {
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
            pages += b["pages"].as_u64().unwrap_or_default();
            let finished = mark == "finished" || b["shelf"]["effective"] == "finished";
            completed += usize::from(finished);
            if read(b) || finished {
                furthest = Some(n);
            } else if mark != "reading" {
                unread.push(i);
            }
        }
        keep.extend(latest(&rows, &numbers, false));
        keep.extend(latest(&rows, &numbers, true));
        keep.extend(
            rows.iter()
                .enumerate()
                .max_by_key(|(_, b)| b["libraryOrder"].as_u64())
                .map(|(i, _)| i),
        );
        // The banner breaks time ties in catalog order, unlike the picker.
        recent.sort_by_key(|&i| (std::cmp::Reverse(time(rows[i])), indices[i]));
        // The Recent dialog remains available even when the two most
        // recent reads are far apart and belong to this one series.
        keep.extend(recent.iter().take(2).copied());
        if let Some(&at) = recent.first() {
            // Four shortcuts and five proposed downloads plus one lookahead.
            keep.extend(at.saturating_sub(5)..(at + 7).min(rows.len()));
        }
        let gaps = |shelf: bool| {
            let mut misses = unread
                .iter()
                .copied()
                .filter(|&i| numbers[i] < furthest && (!shelf || rows[i]["onShelf"] == true));
            let first = misses.next();
            json!({"count":usize::from(first.is_some())+misses.count(),"first":first})
        };
        if keep.len() >= rows.len() {
            continue;
        }
        let summary = json!({"revision":revision(group,&rows)?,"count":count,"pages":pages,
            "onShelf":on_shelf,"history":history,"completed":completed,"furthest":furthest,
            "gaps":gaps(false),"shelfGaps":gaps(true)});
        let mut compact = Vec::new();
        let mut subset = Vec::new();
        for (slot, chapter) in chapters.iter().enumerate() {
            if !keep.contains(&slot) {
                remove.insert(indices[slot]);
                continue;
            }
            if rows[slot]["onShelf"] == true {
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
        let mut at = 0;
        books.retain(|_| {
            at += 1;
            !remove.contains(&(at - 1))
        });
        result["historyPartial"] = json!(true);
        result["summarized"] = json!(true);
    }
    Ok(())
}
