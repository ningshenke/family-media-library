use super::{Chapter, Series, groups};
use crate::db::Result;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::collections::HashMap;

fn fold(s: &str) -> String {
    s.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            '０'..='９' => char::from(b'0' + (c as u32 - '０' as u32) as u8),
            '話' => '话',
            _ => c,
        })
        .collect()
}

// Only interpret an attached number with an explicit marker. A series title
// ending in a digit must remain searchable as a title.
fn issue(term: &str) -> Option<(&str, u32)> {
    let bare = term.strip_suffix(['话', '回']).unwrap_or(term);
    let (prefix, number) = bare.rsplit_once('第').unwrap_or(("", bare));
    if number.is_empty() || !number.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some((prefix, number.parse().ok()?))
}

fn matches(title: &str, chapter: &Chapter, terms: &[String]) -> bool {
    terms.iter().all(|t| {
        if title.contains(t) {
            return true;
        }
        if let Some((prefix, n)) = issue(t) {
            return title.contains(prefix) && chapter.number == Some(n);
        }
        fold(&chapter.label).contains(t)
    })
}

pub(crate) fn page(
    db: &Connection,
    uid: i64,
    phrase: &str,
    offset: u32,
    limit: u32,
) -> Result<Value> {
    // Reuse the catalog's grouping rules and shared_locations boundary. Do
    // not read original pages, scan disk, or treat private OPDS paths as series.
    let series = groups(db, uid, None, false)?;
    let mut positions = HashMap::new();
    if !series.is_empty() {
        let mut q = db.prepare(
            "SELECT p.book,p.page,max(p.updated_at,coalesce(v.opened_at,0))
            FROM progress p JOIN books b ON b.id=p.book
            LEFT JOIN book_last_opened v ON v.book=p.book AND v.user_id=p.user_id
            WHERE p.user_id=?1 AND b.format IN ('pdf','cbz','comic-dir')",
        )?;
        let mut rows = q.query([uid])?;
        while let Some(r) = rows.next()? {
            positions.insert(
                r.get::<_, String>(0)?,
                (r.get::<_, u32>(1)?, r.get::<_, i64>(2)?),
            );
        }
    }
    let needle = fold(phrase);
    let terms: Vec<_> = needle.split_whitespace().map(str::to_owned).collect();
    let mut results = Vec::new();
    for Series {
        folder, chapters, ..
    } in series
    {
        let name = folder.rsplit('/').next().unwrap_or(&folder);
        let title = fold(name);
        let whole = terms.iter().all(|t| title.contains(t));
        let count = chapters.iter().filter(|c| c.number.is_some()).count();
        let start = if whole {
            chapters
                .iter()
                .enumerate()
                .filter(|(_, c)| c.number.is_some())
                .max_by_key(|(i, c)| (positions.get(&c.book).map(|p| p.1), std::cmp::Reverse(*i)))
                .map(|(i, _)| i)
        } else {
            None
        };
        let rank = if title == needle {
            0
        } else if title.starts_with(&needle) {
            1
        } else {
            2
        };
        for (i, c) in chapters.iter().enumerate() {
            if whole {
                if start != Some(i) {
                    continue;
                }
            } else if !matches(&title, c, &terms) {
                continue;
            }
            let at = positions
                .get(&c.book)
                .map(|p| format!(" · 第 {} 页", p.0 + 1))
                .unwrap_or_default();
            let (text, detail) = if whole {
                (name.to_owned(), format!("共 {count} 话 · {}{at}", c.label))
            } else {
                (
                    format!("{name} · {}", c.label),
                    format!("共 {count} 话{at}"),
                )
            };
            results.push((
                rank,
                json!({"type":"comic","id":c.book,"folder":folder,
                "label":c.label,"title":text,"detail":detail,"whole":whole}),
            ));
        }
    }
    results.sort_by_key(|r| r.0);
    let next = offset
        .checked_add(limit)
        .filter(|n| (*n as usize) < results.len());
    let items: Vec<_> = results
        .into_iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|r| r.1)
        .collect();
    Ok(json!({"kind":"comics","items":items,"next":next}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn specific_issue_and_title_digits() {
        let c = super::super::chapter("第007话（夜雨）.pdf", "id".to_owned(), false).unwrap();
        for text in ["远方 第７話", "远方第7回", "远方 007", "夜雨"] {
            let terms: Vec<_> = text.split_whitespace().map(fold).collect();
            assert!(matches("远方", &c, &terms));
        }
        for text in ["远方第17话", "远方7", "别人第七话", "第0话"] {
            assert!(!matches("远方", &c, &[fold(text)]));
        }
    }
}
