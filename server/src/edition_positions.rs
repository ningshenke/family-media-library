use crate::{
    annotations::FOLLOWING,
    db::{Error, Result},
};
use aho_corasick::AhoCorasick;
use rusqlite::Connection;
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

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

struct Page {
    number: i64,
    bytes: Range<usize>,
    image: Option<String>,
}

/// Keep one copy of the text. Storage boundaries add no characters, just
/// like annotation fragments. A gap, empty page or picture ends a run.
#[derive(Default)]
struct Edition {
    text: String,
    pages: Vec<Page>,
    runs: Vec<Range<usize>>,
}

impl Edition {
    fn load(db: &Connection, id: &str) -> Result<Self> {
        let mut stmt = db.prepare(
            "SELECT p.number,p.body,c.sha256 FROM pages p
             LEFT JOIN comic_pages c ON c.book=p.book AND c.page=p.number
             WHERE p.book=? ORDER BY p.number",
        )?;
        let mut rows = stmt.query([id])?;
        let mut book = Self::default();
        while let Some(row) = rows.next()? {
            book.push(row.get(0)?, &row.get::<_, String>(1)?, row.get(2)?);
        }
        Ok(book)
    }

    fn push(&mut self, number: i64, body: &str, image: Option<String>) {
        let start = self.text.len();
        if image.is_none() && !body.is_empty() {
            self.text.push_str(body);
            let adjacent = self
                .pages
                .last()
                .is_some_and(|p| !p.bytes.is_empty() && p.number.checked_add(1) == Some(number));
            if adjacent && let Some(run) = self.runs.last_mut() {
                run.end = self.text.len();
            } else {
                self.runs.push(start..self.text.len());
            }
        }
        self.pages.push(Page {
            number,
            bytes: start..self.text.len(),
            image,
        });
    }

    fn body(&self, page: &Page) -> &str {
        &self.text[page.bytes.clone()]
    }

    fn page_at(&self, byte: usize) -> Option<&Page> {
        self.pages
            .get(self.pages.partition_point(|p| p.bytes.end <= byte))
    }

    // Both ends must be on consecutive text pages within the same span
    // supported by the annotation API. A cursor has an empty quote.
    fn checked_run(&self, start: usize, quote: &str) -> Option<&Range<usize>> {
        let run = self
            .runs
            .get(self.runs.partition_point(|r| r.end <= start))?;
        if !self.text.get(start..run.end)?.starts_with(quote) {
            return None;
        }
        let end = start + quote.len().saturating_sub(1);
        let first = self.page_at(start)?;
        let last = self.page_at(end)?;
        (last.number - first.number <= i64::from(FOLLOWING)).then_some(run)
    }

    fn span(&self, start: usize, quote: &str) -> Option<Span> {
        self.checked_run(start, quote)?;
        let page = self.page_at(start)?;
        let offset = self.text[page.bytes.start..start].chars().count() as i64;
        Some(Span {
            page: page.number,
            offset,
            end: offset + quote.chars().count() as i64,
        })
    }

    fn contexts(&self, run: &Range<usize>, start: usize, quote: &str) -> Vec<Anchor<'_>> {
        let end = start + quote.len();
        let left = self.text[run.start..start]
            .char_indices()
            .rev()
            .nth(23)
            .map_or(run.start, |(i, _)| run.start + i);
        let right = self.text[end..run.end]
            .char_indices()
            .nth(24)
            .map_or(run.end, |(i, _)| end + i);
        let cursor = quote.is_empty();
        let through = if cursor {
            self.text[start..right]
                .char_indices()
                .nth(1)
                .map_or(right, |(i, _)| start + i)
        } else {
            end
        };
        let mut contexts = Vec::<Anchor>::new();
        for (a, b, min) in [
            (left, right, 4),
            (
                start,
                if cursor { right } else { end },
                if cursor { 8 } else { 4 },
            ),
            (left, through, 8),
        ] {
            let needle = &self.text[a..b];
            if needle.chars().filter(|ch| !ch.is_whitespace()).count() < min {
                continue;
            }
            let before = start - a;
            if !contexts
                .iter()
                .any(|c| c.before == before && c.needle == needle)
            {
                contexts.push(Anchor { needle, before });
            }
        }
        contexts
    }
}

#[derive(Clone, Copy)]
enum Occurrence {
    One(usize),
    Many,
}
struct Anchor<'a> {
    needle: &'a str,
    // Byte distance from the beginning of the match to the first selected
    // character. The matched prefix can itself cross storage boundaries.
    before: usize,
}

pub fn locate(
    db: &Connection,
    old: &str,
    new: &str,
    requested: &HashSet<(Span, String)>,
) -> Result<HashMap<(Span, String), Match>> {
    if requested.is_empty() {
        return Ok(HashMap::new());
    }
    let source = Edition::load(db, old)?;
    let target = Edition::load(db, new)?;
    locate_in(&source, &target, requested)
}

fn locate_in(
    source: &Edition,
    target: &Edition,
    requested: &HashSet<(Span, String)>,
) -> Result<HashMap<(Span, String), Match>> {
    let mut result = HashMap::new();
    let mut texts = HashSet::new();
    let mut images = HashMap::new();
    for page in &target.pages {
        if let Some(hash) = &page.image {
            images
                .entry(hash.as_str())
                .and_modify(|x| *x = None)
                .or_insert(Some(page.number));
        } else if !page.bytes.is_empty() {
            texts.insert(target.body(page));
        }
    }
    let mut searches = Vec::new();
    let mut patterns = HashSet::new();
    for (at, quote) in requested {
        let key = (*at, quote.clone());
        result.insert(key.clone(), Match::Missing);
        let Ok(index) = source
            .pages
            .binary_search_by_key(&at.page, |page| page.number)
        else {
            continue;
        };
        let old = &source.pages[index];
        if at.offset < 0 || at.end.checked_sub(at.offset) != Some(quote.chars().count() as i64) {
            continue;
        }
        if let Some(image) = &old.image {
            if at.offset == 0
                && quote.is_empty()
                && let Some(found) = images.get(image.as_str())
            {
                result.insert(
                    key,
                    found.map_or(Match::Ambiguous, |page| Match::One(Span { page, ..*at })),
                );
            }
            continue;
        }
        let body = source.body(old);
        if body.trim().is_empty() {
            continue;
        }
        let Some((local, _)) = body.char_indices().nth(at.offset as usize) else {
            continue;
        };
        let start = old.bytes.start + local;
        let Some(run) = source.checked_run(start, quote) else {
            continue;
        };
        let mut contexts = source.contexts(run, start, quote);
        // An identical page is strong evidence only if its entire text
        // is unique, including occurrences split across other pages.
        if start + quote.len() <= old.bytes.end && texts.contains(body) {
            contexts.insert(
                0,
                Anchor {
                    needle: body,
                    before: local,
                },
            );
        }
        patterns.extend(contexts.iter().map(|c| c.needle));
        searches.push((key, contexts));
    }
    if patterns.is_empty() {
        return Ok(result);
    }
    let patterns: Vec<_> = patterns.into_iter().collect();
    let searcher = AhoCorasick::new(&patterns).map_err(Error::internal)?;
    let mut hits = HashMap::new();
    for run in &target.runs {
        for hit in searcher.find_overlapping_iter(&target.text[run.clone()]) {
            hits.entry(patterns[hit.pattern().as_usize()])
                .and_modify(|h| *h = Occurrence::Many)
                .or_insert(Occurrence::One(run.start + hit.start()));
        }
    }
    for (key, contexts) in searches {
        let mut found = None;
        let mut ambiguous = false;
        for (i, c) in contexts.iter().enumerate() {
            match hits.get(c.needle) {
                Some(Occurrence::One(byte)) => {
                    let Some(span) = target.span(byte + c.before, &key.1) else {
                        continue;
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

#[cfg(test)]
mod tests {
    use super::*;

    fn book(chunks: &[&str]) -> Edition {
        let mut book = Edition::default();
        for (i, text) in chunks.iter().enumerate() {
            book.push(i as i64, text, None);
        }
        book
    }

    fn at(page: i64, offset: i64, quote: &str) -> Span {
        Span {
            page,
            offset,
            end: offset + quote.chars().count() as i64,
        }
    }

    fn locate_one(old: &Edition, new: &Edition, from: Span, quote: &str) -> Match {
        let key = (from, quote.to_owned());
        locate_in(old, new, &HashSet::from([key.clone()])).unwrap_or_else(|err| panic!("{}", err.1))
            [&key]
    }

    #[test]
    fn all_new_splits_preserve_scalar_positions_and_end_exclusivity() {
        let prefix = "序言𠮷雨夜";
        let quote = "船灯🌙划过长河";
        let old = book(&["序言𠮷雨夜船灯", "🌙", "划过长河，晚风吹过"]);
        let text = format!("{prefix}{quote}，晚风吹过");
        let from = at(0, 5, quote);
        for split in 1..text.chars().count() {
            let (left, right) = text.split_at(text.char_indices().nth(split).unwrap().0);
            let target = book(&[left, right]);
            let (page, offset) = if split <= 5 {
                (1, 5 - split as i64)
            } else {
                (0, 5)
            };
            let to = at(page, offset, quote);
            assert_eq!(
                locate_one(&old, &target, from, quote),
                Match::One(to),
                "split {split}"
            );
            assert_eq!(
                locate_one(&target, &old, to, quote),
                Match::One(from),
                "return {split}"
            );
        }
        assert_eq!(
            locate_one(&old, &book(&[&text]), from, quote),
            Match::One(from)
        );
        assert_eq!(
            locate_one(
                &old,
                &book(&["序言𠮷", "雨夜", "船灯🌙划过长河，晚风吹过"]),
                at(1, 0, ""),
                ""
            ),
            Match::One(at(2, 2, ""))
        );
    }

    #[test]
    fn missing_and_repeated_tails_never_use_the_start_page_alone() {
        let quote = "青山隔着江水";
        let old = book(&["青山", "隔着", "江水"]);
        let from = at(0, 0, quote);
        for pages in [
            vec!["青山", "隔着", "湖水"],
            vec!["青山", "隔着"],
            vec!["青山", "", "隔着江水"],
        ] {
            assert_eq!(locate_one(&old, &book(&pages), from, quote), Match::Missing);
        }
        let repeated = book(&[quote, "青山隔着", "江水"]);
        for source in [&old, &book(&[quote])] {
            assert_eq!(locate_one(source, &repeated, from, quote), Match::Ambiguous);
        }
        let mut gap = book(&["青山"]);
        gap.push(2, "隔着江水", None);
        assert_eq!(locate_one(&old, &gap, from, quote), Match::Missing);
        let mut picture = book(&["青山"]);
        picture.push(1, "图", Some("cover".into()));
        picture.push(2, "隔着江水", None);
        assert_eq!(locate_one(&old, &picture, from, quote), Match::Missing);
        assert_eq!(locate_one(&picture, &old, from, quote), Match::Missing);
    }

    #[test]
    fn use_context_for_repeated_quote_and_refuse_unrenderable_ranges() {
        let quote = "潮声阵阵";
        let old = book(&["北岸潮声", "阵阵，雨停"]);
        let new = book(&["别处潮声阵阵南岸，北岸", "潮声阵阵，雨停"]);
        assert_eq!(
            locate_one(&old, &new, at(0, 2, quote), quote),
            Match::One(at(1, 0, quote))
        );
        for count in [FOLLOWING as usize + 1, FOLLOWING as usize + 2] {
            let words = vec!["水"; count];
            let quote = words.join("");
            let source = book(&[&quote]);
            let target = book(&words);
            let span = at(0, 0, &quote);
            let expect = if count == FOLLOWING as usize + 1 {
                Match::One(span)
            } else {
                Match::Missing
            };
            assert_eq!(locate_one(&source, &target, span, &quote), expect);
            assert_eq!(locate_one(&target, &source, span, &quote), expect);
        }
    }
}
