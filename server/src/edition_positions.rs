use crate::db::{Error, Result};
use aho_corasick::AhoCorasick;
use rusqlite::Connection;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
pub struct Span {
    pub page: i64,
    pub offset: i64,
    pub end: i64,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Match {
    One(Span),
    Ambiguous,
    Missing,
}
#[derive(Default)]
struct Page {
    body: String,
    image: Option<String>,
}
fn pages(db: &Connection, id: &str) -> Result<HashMap<i64, Page>> {
    let mut stmt=db.prepare("SELECT p.number,p.body,c.sha256 FROM pages p LEFT JOIN comic_pages c ON c.book=p.book AND c.page=p.number WHERE p.book=?")?;
    let data = stmt.query_map([id], |r| {
        Ok((
            r.get(0)?,
            Page {
                body: r.get(1)?,
                image: r.get(2)?,
            },
        ))
    })?;
    Ok(data.collect::<rusqlite::Result<_>>()?)
}

#[derive(Clone, Copy)]
enum Occurrence {
    One(i64, usize),
    Many,
}
/// Offsets in records are Unicode scalars. Search byte positions stay internal.
struct Anchor {
    needle: String,
    before: usize,
}
struct Search {
    at: Span,
    contexts: Vec<Anchor>,
}

pub fn locate(
    db: &Connection,
    old: &str,
    new: &str,
    requested: &HashSet<(Span, String)>,
) -> Result<HashMap<(Span, String), Match>> {
    let mut result = HashMap::new();
    if requested.is_empty() {
        return Ok(result);
    }
    let old_pages = pages(db, old)?;
    let new_pages = pages(db, new)?;
    let mut texts = HashMap::new();
    let mut images = HashMap::new();
    for (&number, page) in &new_pages {
        if let Some(hash) = &page.image {
            images
                .entry(hash.as_str())
                .and_modify(|x| *x = None)
                .or_insert(Some(number));
        } else if !page.body.trim().is_empty() {
            texts
                .entry(page.body.as_str())
                .and_modify(|x| *x = None)
                .or_insert(Some(number));
        }
    }
    let mut searches = Vec::new();
    let mut patterns = HashSet::new();
    for (at, quote) in requested {
        let key = (*at, quote.clone());
        result.insert(key.clone(), Match::Missing);
        let Some(old) = old_pages.get(&at.page) else {
            continue;
        };
        if at.offset < 0 || at.end < at.offset {
            continue;
        }
        let start = at.offset as usize;
        let len = (at.end - at.offset) as usize;
        if let Some(image) = &old.image {
            if start == 0
                && len == 0
                && let Some(found) = images.get(image.as_str())
            {
                result.insert(
                    key,
                    found.map_or(Match::Ambiguous, |page| Match::One(Span { page, ..*at })),
                );
            }
            continue;
        }
        if old.body.trim().is_empty() {
            continue;
        }
        let chars: Vec<_> = old.body.chars().collect();
        if start >= chars.len() || len > chars.len() - start {
            continue;
        }
        if len > 0 && !chars[start..start + len].iter().copied().eq(quote.chars()) {
            continue;
        }
        match texts.get(old.body.as_str()) {
            Some(Some(page)) => {
                result.insert(key, Match::One(Span { page: *page, ..*at }));
                continue;
            }
            Some(None) => {
                result.insert(key, Match::Ambiguous);
                continue;
            }
            None => (),
        }
        let point = start + len;
        let left = start.saturating_sub(24);
        let right = (point + 24).min(chars.len());
        let mut contexts = Vec::new();
        for (a, b, min) in [
            (left, right, 4),
            (
                start,
                if len == 0 { right } else { point },
                if len == 0 { 8 } else { 4 },
            ),
            (
                left,
                if len == 0 {
                    (start + 1).min(right)
                } else {
                    point
                },
                8,
            ),
        ] {
            let needle: String = chars[a..b].iter().collect();
            if needle.chars().filter(|ch| !ch.is_whitespace()).count() < min {
                continue;
            }
            if contexts
                .iter()
                .any(|c: &Anchor| c.needle == needle && c.before == start - a)
            {
                continue;
            }
            patterns.insert(needle.clone());
            contexts.push(Anchor {
                needle,
                before: start - a,
            });
        }
        searches.push((key, Search { at: *at, contexts }));
    }
    if patterns.is_empty() {
        return Ok(result);
    }
    let patterns: Vec<_> = patterns.into_iter().collect();
    let searcher = AhoCorasick::new(&patterns).map_err(Error::internal)?;
    let mut hits = HashMap::new();
    for (&number, page) in &new_pages {
        if page.image.is_some() {
            continue;
        }
        for hit in searcher.find_overlapping_iter(&page.body) {
            hits.entry(patterns[hit.pattern().as_usize()].as_str())
                .and_modify(|h| *h = Occurrence::Many)
                .or_insert(Occurrence::One(number, hit.start()));
        }
    }
    for (key, s) in searches {
        let mut found = None;
        let mut ambiguous = false;
        for (i, c) in s.contexts.iter().enumerate() {
            match hits.get(c.needle.as_str()) {
                Some(Occurrence::One(page, byte)) => {
                    let pos = (new_pages[page].body[..*byte].chars().count() + c.before) as i64;
                    let span = Span {
                        page: *page,
                        offset: pos,
                        end: pos + s.at.end - s.at.offset,
                    };
                    if found.is_some_and(|prior| prior != span) {
                        found = None;
                        ambiguous = true;
                        break;
                    }
                    found = Some(span);
                    // A match of the full surrounding passage is sufficient.
                    if i == 0 {
                        break;
                    }
                }
                Some(Occurrence::Many) => ambiguous = true,
                None => (),
            }
        }
        result.insert(
            key,
            found.map_or(
                if ambiguous {
                    Match::Ambiguous
                } else {
                    Match::Missing
                },
                Match::One,
            ),
        );
    }
    Ok(result)
}
