use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    library::available,
    locator::Locator,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
pub struct Style {
    pub(crate) color: String,
    #[serde(default)]
    pub(crate) note: String,
    #[serde(default)]
    pub(crate) tags: Vec<String>,
}

impl Style {
    pub(crate) fn normalized_tags(&self) -> Result<Vec<String>> {
        if !matches!(self.color.as_str(), "amber" | "green" | "blue" | "pink") {
            return Err(Error::bad("请选择有效的高亮颜色"));
        }
        if self.note.chars().count() > 4096 || self.note.contains('\0') {
            return Err(Error::bad("批注最多 4096 字且不能包含空字符"));
        }
        if self.tags.len() > 12
            || self
                .tags
                .iter()
                .any(|tag| tag.trim().is_empty() || tag.chars().count() > 32 || tag.contains('\0'))
        {
            return Err(Error::bad("最多 12 个标签，每个标签为 1 到 32 字"));
        }
        let mut tags = Vec::new();
        for tag in &self.tags {
            if !tags.contains(&tag.trim()) {
                tags.push(tag.trim());
            }
        }
        Ok(tags.into_iter().map(str::to_owned).collect())
    }

    fn checked_tags(&self) -> Result<String> {
        serde_json::to_string(&self.normalized_tags()?).map_err(Error::internal)
    }
}

// One logical annotation keeps one revision and one quote. end_offset is
// exclusive, counted from the start of the first storage page. Page breaks
// add no characters. Reconstruct the fragments from the current original,
// never from a client's cached or corrected rendering.
// Includes the first page plus the short runs a full text screen can join.
pub(crate) const NOTE_PAGES: u32 = 64;
pub(crate) const FOLLOWING: u32 = NOTE_PAGES - 1;

#[derive(Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Part {
    pub(crate) page: u32,
    offset: u32,
    pub(crate) end_offset: u32,
    quote: String,
}

pub(crate) fn verified_parts(
    db: &Connection,
    book: &str,
    page: u32,
    mut offset: u32,
    mut quote: &str,
) -> rusqlite::Result<Option<Vec<Part>>> {
    let mut stmt = db.prepare_cached(
        "SELECT number, body FROM pages WHERE book=? AND number BETWEEN ? AND ? ORDER BY number",
    )?;
    let mut rows = stmt.query(params![book, page, page.saturating_add(FOLLOWING)])?;
    let mut parts = Vec::new();
    while let Some(row) = rows.next()? {
        let number: u32 = row.get(0)?;
        if number != page + parts.len() as u32 {
            break;
        }
        let body: String = row.get(1)?;
        let Some((byte, _)) = body.char_indices().nth(offset as usize) else {
            break;
        };
        let tail = &body[byte..];
        let (part, rest) = if let Some(rest) = quote.strip_prefix(tail) {
            (tail, rest)
        } else if tail.starts_with(quote) {
            (quote, "")
        } else {
            break;
        };
        parts.push(Part {
            page: number,
            offset,
            end_offset: offset + part.chars().count() as u32,
            quote: part.to_owned(),
        });
        if rest.is_empty() {
            return Ok(Some(parts));
        }
        quote = rest;
        offset = 0;
    }
    Ok(None)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct New {
    parts: Option<Vec<Part>>,
    page: u32,
    offset: u32,
    end_offset: u32,
    quote: String,
    #[serde(flatten)]
    style: Style,
}

pub async fn create(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
    Json(entry): Json<New>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let count = entry
        .end_offset
        .checked_sub(entry.offset)
        .unwrap_or_default();
    if !(1..=4096).contains(&count)
        || entry.quote.chars().count() != count as usize
        || entry.quote.contains('\0')
    {
        return Err(Error::bad("选区应包含 1 到 4096 字"));
    }
    let tags = entry.style.checked_tags()?;
    store.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid = user(&tx,&key)?.id;
        available(&tx, uid, &book)?;
        let body = Locator{page:entry.page,offset:entry.offset}.checked_body(&tx,&book)?;
        let matched = match &entry.parts {
            Some(parts) => (2..=FOLLOWING as usize + 1).contains(&parts.len())
                && verified_parts(&tx, &book, entry.page, entry.offset, &entry.quote)?.as_ref() == Some(parts),
            None => body.chars().skip(entry.offset as usize).take(count as usize).eq(entry.quote.chars()),
        };
        if !matched {
            return Err(Error::conflict("此处正文已变化，请重新选中原文"));
        }
        let inserted = tx.execute(
            "INSERT INTO annotations(user_id,book,page,offset,end_offset,quote,color,note,tags)
             VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,book,page,offset,end_offset,quote) DO NOTHING",
            params![uid, book, entry.page, entry.offset, entry.end_offset, entry.quote, entry.style.color, entry.style.note, tags],
        )?;
        let (id, revision) = if inserted == 1 { (tx.last_insert_rowid(), 1i64) } else {
            tx.query_row("SELECT id,revision FROM annotations WHERE user_id=? AND book=? AND page=? AND offset=? AND end_offset=? AND quote=? AND color=? AND note=? AND tags=?",
                params![uid,book,entry.page,entry.offset,entry.end_offset,entry.quote,entry.style.color,entry.style.note,tags], |r| Ok((r.get(0)?,r.get(1)?))).optional()?
                .ok_or_else(|| Error::conflict("此选区已有笔记，请打开原笔记编辑"))?
        };
        tx.commit()?;
        Ok(Json(json!({"id":id,"revision":revision})))
    }).await
}

#[derive(Deserialize, Default)]
pub struct Filter {
    book: Option<String>,
    page: Option<u32>,
    #[serde(skip)]
    preview_end: Option<u32>,
    #[serde(rename = "fromPage")]
    from_page: Option<u32>,
    #[serde(rename = "throughPage")]
    through_page: Option<u32>,
    q: Option<String>,
    before: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    #[serde(skip_serializing_if = "Option::is_none")]
    parts: Option<Vec<Part>>,
    display_page: Option<u32>,
    id: i64,
    book: String,
    title: String,
    page: u32,
    offset: u32,
    end_offset: u32,
    quote: String,
    color: String,
    note: String,
    tags: Vec<String>,
    revision: i64,
    created_at: i64,
    updated_at: i64,
    anchor: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    publication_offset: Option<usize>,
}

fn list_rows(db: &Connection, uid: i64, filter: &Filter, limit: i64) -> Result<Vec<Annotation>> {
    let term = filter.q.as_deref().unwrap_or("").trim();
    if term.chars().count() > 128 {
        return Err(Error::bad("查找词最多 128 字"));
    }
    let mut stmt = db.prepare(&format!(
        "{} SELECT a.id,a.book,b.title,a.page,a.offset,a.end_offset,a.quote,a.color,a.note,a.tags,a.revision,a.created_at,a.updated_at,
         CASE WHEN NOT EXISTS(SELECT 1 FROM book_access WHERE book=a.book AND owner IN(0,?1)) THEN 'unavailable'
              WHEN a.end_offset>length(p.body) THEN 'spanning'
              WHEN substr(p.body,a.offset+1,a.end_offset-a.offset)=a.quote THEN 'matched' ELSE 'changed' END,
         CASE WHEN ?7 IS NOT NULL THEN substr(p.body,1,a.offset) END,
         (SELECT j.key FROM epub_layouts e,json_each(e.page_order) j WHERE e.book=a.book AND j.value=a.page)
         FROM annotations a JOIN catalog b ON b.id=a.book LEFT JOIN pages p ON p.book=a.book AND p.number=a.page
         WHERE a.user_id=?1 AND (?2 IS NULL OR a.book=?2) AND (?3 IS NULL OR a.page BETWEEN ?3 AND coalesce(?9,?3) OR
            (a.page BETWEEN ?3-{FOLLOWING} AND ?3-1 AND a.end_offset>length(p.body)
             AND EXISTS(SELECT 1 FROM book_access WHERE book=a.book AND owner IN(0,?1))
             AND a.end_offset>(SELECT sum(length(body)) FROM pages WHERE book=a.book AND number>=a.page AND number<?3)))
         AND (?4='' OR instr(lower(b.title),lower(?4)) OR instr(lower(a.note),lower(?4)) OR instr(lower(a.quote),lower(?4))
              OR EXISTS(SELECT 1 FROM json_each(a.tags) WHERE instr(lower(value),lower(?4))))
         AND (?7 IS NULL OR a.page>=?7) AND (?8 IS NULL OR a.page<=?8)
         AND a.id<?5 ORDER BY a.id DESC LIMIT ?6",crate::metadata::CATALOG))?;
    let rows = stmt.query_map(
        params![
            uid,
            filter.book,
            filter.page,
            term,
            filter.before.unwrap_or(i64::MAX),
            limit,
            filter.from_page,
            filter.through_page,
            filter.preview_end
        ],
        |r| {
            let raw: String = r.get(9)?;
            let tags = serde_json::from_str(&raw).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    9,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })?;
            Ok(Annotation {
                parts: None,
                display_page: r.get(15)?,
                id: r.get(0)?,
                book: r.get(1)?,
                title: r.get(2)?,
                page: r.get(3)?,
                offset: r.get(4)?,
                end_offset: r.get(5)?,
                quote: r.get(6)?,
                color: r.get(7)?,
                note: r.get(8)?,
                tags,
                revision: r.get(10)?,
                created_at: r.get(11)?,
                updated_at: r.get(12)?,
                anchor: r.get(13)?,
                publication_offset: r
                    .get::<_, Option<String>>(14)?
                    .map(|prefix| prefix.chars().filter(|c| !c.is_whitespace()).count()),
            })
        },
    )?;
    let mut items = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    for item in &mut items {
        if item.anchor == "spanning" {
            item.parts = verified_parts(db, &item.book, item.page, item.offset, &item.quote)?;
            item.anchor = if item.parts.is_some() {
                "matched"
            } else {
                "changed"
            }
            .into();
        }
    }
    Ok(items)
}

// An inclusive preview also needs notes that start before its first page.
// If there are too many notes, the reader uses normal paginated queries.
pub(crate) fn preview_notes(
    db: &Connection,
    uid: i64,
    book: &str,
    start: u32,
    end: u32,
) -> Result<Option<Vec<Annotation>>> {
    let filter = Filter {
        book: Some(book.to_owned()),
        page: Some(start),
        preview_end: Some(end),
        ..Filter::default()
    };
    let notes = list_rows(db, uid, &filter, 41)?;
    Ok((notes.len() <= 40).then_some(notes))
}

pub async fn list(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            let mut items = list_rows(db, uid, &filter, 41)?;
            let next = if items.len() > 40 {
                items.pop();
                items.last().map(|item| item.id)
            } else {
                None
            };
            Ok(Json(json!({"items":items,"next":next})))
        })
        .await
}

#[derive(Deserialize)]
pub struct Update {
    revision: i64,
    #[serde(flatten)]
    style: Style,
}
#[derive(Deserialize)]
pub struct Revision {
    revision: i64,
}

fn check_revision(db: &Connection, uid: i64, id: i64, revision: i64) -> Result<()> {
    let current: i64 = db
        .query_row(
            "SELECT revision FROM annotations WHERE user_id=? AND id=?",
            params![uid, id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| Error(StatusCode::NOT_FOUND, "未找到这条笔记".into()))?;
    if current != revision {
        return Err(Error::conflict("笔记已在另一端修改，请重新打开后编辑"));
    }
    Ok(())
}

pub async fn update(
    State(store): State<Store>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(edit): Json<Update>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let tags = edit.style.checked_tags()?;
    store.work(move |db| {
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=user(&tx,&key)?.id;
        check_revision(&tx,uid,id,edit.revision)?;
        tx.execute("UPDATE annotations SET color=?,note=?,tags=?,revision=revision+1,updated_at=unixepoch() WHERE user_id=? AND id=?",params![edit.style.color,edit.style.note,tags,uid,id])?;
        tx.commit()?;
        Ok(Json(json!({"id":id,"revision":edit.revision+1})))
    }).await
}

pub async fn remove(
    State(store): State<Store>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Query(rev): Query<Revision>,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            check_revision(&tx, uid, id, rev.revision)?;
            tx.execute(
                "DELETE FROM annotations WHERE user_id=? AND id=?",
                params![uid, id],
            )?;
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}

pub async fn export(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let tx=db.transaction()?;
        let uid=user(&tx,&key)?.id;
        let items=list_rows(&tx,uid,&Filter{before:None,..filter},-1)?;
        Ok(Json(json!({"format":"reader-rs.annotations","version":1,"offsetUnit":"unicode-scalar","endExclusive":true,"items":items})))
    }).await
}
