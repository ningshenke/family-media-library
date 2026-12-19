use crate::{
    auth::{session, user},
    corrections::{Correction, Projection, search_rules},
    db::{Error, Result, Store},
    library::available,
    locator::Locator,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};

const BATCH_SIZE: usize = 30;
const PAGE_WINDOW: usize = 64;

#[derive(Deserialize)]
pub struct Request {
    query: String,
    #[serde(default)]
    cursor: Locator,
    #[serde(default)]
    incremental: bool,
    layout_revision: Option<i64>,
    correction_revision: Option<i64>,
}

// Context coordinates count Unicode scalars in the returned text, including
// whitespace. They are independent of the page and correction coordinates.
#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Excerpt {
    excerpt: String,
    excerpt_start: usize,
    excerpt_end: usize,
}

#[derive(Serialize)]
pub struct Hit {
    start: Locator,
    end: Locator,
    #[serde(flatten)]
    context: Excerpt,
    #[serde(rename = "displayStart", skip_serializing_if = "Option::is_none")]
    display_start: Option<Locator>,
    #[serde(rename = "displayEnd", skip_serializing_if = "Option::is_none")]
    display_end: Option<Locator>,
}
#[derive(Serialize)]
pub struct Batch {
    items: Vec<Hit>,
    next: Option<Locator>,
}

/// Prefix lengths let us match overlapping occurrences and carry a partial match across page boundaries.
fn prefixes(needle: &[char]) -> Vec<usize> {
    let mut table = vec![0; needle.len()];
    let mut length = 0;
    for i in 1..needle.len() {
        while length > 0 && needle[i] != needle[length] {
            length = table[length - 1];
        }
        if needle[i] == needle[length] {
            length += 1;
        }
        table[i] = length;
    }
    table
}

struct Content<'a> {
    book: &'a str,
    headings: Option<&'a str>,
    edits: BTreeMap<u32, Vec<Correction>>,
}
impl Content<'_> {
    fn project(&self, page: u32, body: String) -> Projection {
        Projection::new(
            body,
            self.edits.get(&page).map(Vec::as_slice).unwrap_or_default(),
        )
    }
}
fn occurrences(
    db: &Connection,
    content: &Content,
    cursor: Locator,
    needle: &[char],
    incremental: bool,
    exact: bool,
    cancel: &tokio::sync::oneshot::Sender<()>,
) -> Result<Batch> {
    let book = content.book;
    let mut query=db.prepare("SELECT number,heading IS NOT NULL,body FROM pages WHERE book=? AND number>=? ORDER BY number")?;
    let mut rows = query.query(params![book, cursor.page])?;
    let mut boundaries = db.prepare(
        "SELECT offset FROM txt_headings WHERE book=? AND prefix=? AND page=? ORDER BY offset",
    )?;
    let prefix = prefixes(needle);
    let mut matched = 0;
    let mut recent = VecDeque::with_capacity(needle.len());
    let mut batch = Batch {
        items: Vec::new(),
        next: None,
    };
    let mut scanned = 0;
    while let Some(row) = rows.next()? {
        let page: u32 = row.get(0)?;
        if content.headings.is_none() && row.get::<_, bool>(1)? {
            matched = 0;
            recent.clear();
        }
        if cancel.is_closed() {
            return Ok(batch);
        }
        if incremental && scanned >= PAGE_WINDOW {
            // Restart at the oldest viable prefix, including one on the preceding page.
            let next = if matched > 0 {
                recent[recent.len() - matched]
            } else {
                Locator { page, offset: 0 }
            };
            if (next.page, next.offset) > (cursor.page, cursor.offset) {
                batch.next = Some(next);
                return Ok(batch);
            }
        }
        scanned += 1;
        let starts = match content.headings {
            Some(rule) => boundaries
                .query_map(params![book, rule, page], |r| r.get::<_, u32>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?,
            None => Vec::new(),
        };
        let projection = content.project(page, row.get(2)?);
        let mut starts = starts.into_iter().map(|n| projection.view(n)).peekable();
        for (index, original) in projection.text.chars().enumerate() {
            if index % 4096 == 0 && cancel.is_closed() {
                return Ok(batch);
            }
            let offset = index as u32;
            while starts.peek() == Some(&offset) {
                starts.next();
                matched = 0;
                recent.clear();
            }
            if (page == cursor.page && offset < cursor.offset)
                || (!exact && original.is_whitespace())
            {
                continue;
            }
            let ch = if exact {
                original
            } else {
                original.to_ascii_lowercase()
            };
            if recent.len() == needle.len() {
                recent.pop_front();
            }
            recent.push_back(Locator { page, offset });
            while matched > 0 && needle[matched] != ch {
                matched = prefix[matched - 1];
            }
            if needle[matched] == ch {
                matched += 1;
            }
            if matched == needle.len() {
                let start = recent[0];
                if batch.items.len() == BATCH_SIZE {
                    batch.next = Some(start);
                    return Ok(batch);
                }
                let end = Locator {
                    page,
                    offset: offset + 1,
                };
                batch.items.push(Hit {
                    start,
                    end,
                    context: excerpt(db, content, start, end)?,
                    display_start: None,
                    display_end: None,
                });
                matched = prefix[matched - 1];
            }
        }
        // A hidden heading can now fall just after the last displayed character.
        if starts.peek().is_some() {
            matched = 0;
            recent.clear();
        }
    }
    Ok(batch)
}

fn excerpt(
    db: &Connection,
    content: &Content,
    start: Locator,
    end: Locator,
) -> rusqlite::Result<Excerpt> {
    let mut stmt = db.prepare(
        "SELECT number,body FROM pages WHERE book=? AND number BETWEEN ? AND ? ORDER BY number",
    )?;
    let mut rows = stmt.query(params![content.book, start.page, end.page])?;
    let mut chars = Vec::new();
    let mut excerpt_end = 160;
    while let Some(row) = rows.next()? {
        let page: u32 = row.get(0)?;
        let body = content.project(page, row.get(1)?).text;
        let left = if page == start.page {
            start.offset.saturating_sub(16)
        } else {
            0
        };
        let right = if page == end.page {
            excerpt_end = chars.len() + (end.offset - left) as usize;
            end.offset + 18
        } else {
            u32::MAX
        };
        chars.extend(
            body.chars()
                .skip(left as usize)
                .take((right - left) as usize)
                .take(160 - chars.len()),
        );
        if chars.len() == 160 {
            break;
        }
    }
    Ok(Excerpt {
        excerpt_start: start.offset.min(16) as usize,
        excerpt_end: excerpt_end.min(chars.len()),
        excerpt: chars.into_iter().collect(),
    })
}

/// A bookmark saves at most 40 characters from its starting page. A phrase
/// selected during recovery can cross the new page break, so also recheck
/// the complete match and its surrounding text when committing the import.
#[derive(Deserialize)]
pub(crate) struct BookmarkMatch {
    query: String,
    #[serde(flatten)]
    context: Excerpt,
}

fn valid_phrase(text: &str) -> bool {
    !text.trim().is_empty() && !text.contains('\0') && text.chars().count() <= 80
}

fn original(book: &str) -> Content<'_> {
    Content {
        book,
        headings: None,
        edits: BTreeMap::new(),
    }
}

impl BookmarkMatch {
    pub(crate) fn matches(
        &self,
        db: &Connection,
        book: &str,
        page: u32,
        offset: u32,
    ) -> Result<bool> {
        if !valid_phrase(&self.query) {
            return Ok(false);
        }
        let Some(parts) = crate::annotations::verified_parts(db, book, page, offset, &self.query)?
        else {
            return Ok(false);
        };
        let Some(last) = parts.last() else {
            return Ok(false);
        };
        let end = Locator {
            page: last.page,
            offset: last.end_offset,
        };
        Ok(excerpt(db, &original(book), Locator { page, offset }, end)? == self.context)
    }
}

#[derive(Deserialize)]
pub(crate) struct BookmarkQuery {
    book: String,
    query: String,
    #[serde(default)]
    cursor: Locator,
}

pub(crate) async fn locate_bookmark(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<BookmarkQuery>,
) -> Result<Json<serde_json::Value>> {
    use serde_json::json;
    let key = session(&headers)?;
    if !valid_phrase(&input.query) {
        return Err(Error::bad("请输入 1 到 80 个字符的原文，不能全为空白。"));
    }
    let gate = store.searches.clone();
    let (cancel, connection) = tokio::sync::oneshot::channel();
    let result = store.work(move |db| {
        let tx = db.transaction()?;
        let uid = user(&tx, &key)?.id;
        available(&tx, uid, &input.book)?;
        let _permit = gate.try_acquire_owned().map_err(|_| Error(
            StatusCode::TOO_MANY_REQUESTS, "正在处理其他书内查找，请稍后重试".into()
        ))?;
        let needle = input.query.chars().collect::<Vec<_>>();
        let batch = occurrences(&tx, &original(&input.book), input.cursor, &needle, false, true, &cancel)?;
        let mut stmt = tx.prepare(
            "SELECT substr(p.body,?3+1,40),
              (SELECT j.key FROM epub_layouts e,json_each(e.page_order) j WHERE e.book=p.book AND j.value=p.number)
             FROM pages p WHERE p.book=?1 AND p.number=?2",
        )?;
        let mut items = Vec::new();
        for hit in batch.items {
            let Locator { page, offset } = hit.start;
            if hit.end.page - page > crate::annotations::FOLLOWING ||
                crate::annotations::verified_parts(&tx, &input.book, page, offset, &input.query)?.is_none() {
                continue;
            }
            let (quote, display): (String, Option<u32>) = stmt.query_row(
                params![input.book, page, offset], |row| Ok((row.get(0)?,row.get(1)?)))?;
            let mut context = json!(hit.context);
            context["query"] = json!(input.query);
            items.push(json!({"book":input.book, "page":page, "offset":offset,
                "quote":quote, "displayPage":display.unwrap_or(page), "bookmarkMatch":context}));
        }
        Ok(Json(json!({"items":items,"next":batch.next})))
    }).await;
    drop(connection);
    result
}

pub async fn search(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> Result<Json<Batch>> {
    let key = session(&headers)?;
    let needle: Vec<char> = request
        .query
        .chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if needle.is_empty() || needle.len() > 200 {
        return Err(Error::bad("请输入 1 到 200 个非空白字符"));
    }
    let gate = store.searches.clone();
    // Closing the HTTP future drops the receiver, even while SQLite work is running.
    let (cancel, connection) = tokio::sync::oneshot::channel();
    let result = store
        .work(move |db| {
            let tx = db.transaction()?;
            let db = &tx;
            let uid = user(db, &key)?.id;
            available(db, uid, &book)?;
            let _permit = gate.try_acquire_owned().map_err(|_| {
                Error(
                    StatusCode::TOO_MANY_REQUESTS,
                    "正在处理其他书内查找，请稍后重试".into(),
                )
            })?;
            let rule = request
                .layout_revision
                .map(|rev| crate::txt_layout::search_prefix(db, uid, &book, rev))
                .transpose()?;
            let content = Content {
                book: &book,
                headings: rule.as_deref().filter(|s| !s.is_empty()),
                edits: match request.correction_revision {
                    Some(v) => search_rules(db, uid, &book, v)?,
                    None => BTreeMap::new(),
                },
            };
            let mut batch = occurrences(
                db,
                &content,
                request.cursor,
                &needle,
                request.incremental,
                false,
                &cancel,
            )?;
            let mut pages = BTreeMap::new();
            for hit in &mut batch.items {
                if content.edits.is_empty() {
                    break;
                }
                hit.display_start = Some(hit.start);
                hit.display_end = Some(hit.end);
                for (at, end) in [(&mut hit.start, false), (&mut hit.end, true)] {
                    if !content.edits.contains_key(&at.page) {
                        continue;
                    }
                    let projection = match pages.entry(at.page) {
                        std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                        std::collections::btree_map::Entry::Vacant(entry) => {
                            let body = db.query_row(
                                "SELECT body FROM pages WHERE book=? AND number=?",
                                params![book, at.page],
                                |r| r.get(0),
                            )?;
                            entry.insert(content.project(at.page, body))
                        }
                    };
                    at.offset = projection.source(at.offset, end);
                }
            }
            Ok(Json(batch))
        })
        .await;
    drop(connection);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excerpt_marks_the_actual_match_across_pages_and_clips_long_runs() -> rusqlite::Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "CREATE TABLE pages(book TEXT, number INTEGER, body TEXT);
             INSERT INTO pages VALUES('b',0,'舟🌙 舟🌙'),('b',1,' 渡口。');",
        )?;
        let content = Content {
            book: "b",
            edits: BTreeMap::new(),
            headings: None,
        };
        let start = Locator { page: 0, offset: 3 };
        let end = Locator { page: 1, offset: 3 };
        let context = excerpt(&db, &content, start, end)?;
        assert_eq!((context.excerpt_start, context.excerpt_end), (3, 8));
        assert_eq!(context.excerpt, "舟🌙 舟🌙 渡口。");
        db.execute("UPDATE pages SET body=? WHERE number=0", ["🌙".repeat(240)])?;
        let clipped = excerpt(
            &db,
            &content,
            Locator {
                page: 0,
                offset: 41,
            },
            end,
        )?;
        assert_eq!(clipped.excerpt.chars().count(), 160);
        assert_eq!((clipped.excerpt_start, clipped.excerpt_end), (16, 160));
        Ok(())
    }
}
