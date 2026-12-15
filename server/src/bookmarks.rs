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
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub struct Saved {
    id: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRequest {
    #[serde(flatten)]
    at: Locator,
    expected_quote: Option<String>,
}

pub async fn save(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
    Json(SaveRequest { at, expected_quote }): Json<SaveRequest>,
) -> Result<Json<Saved>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            available(&tx, uid, &book)?;
            let body = at.checked_body(&tx, &book)?;
            let quote: String = body.chars().skip(at.offset as usize).take(40).collect();
            if expected_quote.is_some_and(|expected| expected != quote) {
                return Err(Error(
                    StatusCode::CONFLICT,
                    "书签附近的原文已变化，请核对下载。".into(),
                ));
            }
            tx.execute(
                "INSERT INTO bookmarks(user_id,book,page,offset,quote) VALUES(?,?,?,?,?)
             ON CONFLICT(user_id,book,page,offset) DO NOTHING",
                params![uid, book, at.page, at.offset, quote],
            )?;
            let id = tx.query_row(
                "SELECT id FROM bookmarks WHERE user_id=? AND book=? AND page=? AND offset=?",
                params![uid, book, at.page, at.offset],
                |row| row.get(0),
            )?;
            tx.commit()?;
            Ok(Json(Saved { id }))
        })
        .await
}

#[derive(Deserialize)]
pub struct Filter {
    book: Option<String>,
    before: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    id: i64,
    book: String,
    title: String,
    available: bool,
    page: u32,
    display_page: Option<u32>,
    offset: u32,
    quote: String,
    created_at: i64,
}
#[derive(Serialize)]
pub struct Batch {
    items: Vec<Bookmark>,
    next: Option<i64>,
}

pub async fn list(
    State(store): State<Store>,
    Query(filter): Query<Filter>,
    headers: HeaderMap,
) -> Result<Json<Batch>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let uid=user(db,&key)?.id;
        let mut query=db.prepare(&format!(
            "{} SELECT m.id,m.book,b.title,EXISTS(SELECT 1 FROM book_access WHERE book=b.id AND owner IN(0,?1)),m.page,m.offset,m.quote,m.created_at,(SELECT j.key FROM epub_layouts e,json_each(e.page_order) j WHERE e.book=m.book AND j.value=m.page)
             FROM bookmarks m JOIN catalog b ON b.id=m.book
             WHERE m.user_id=?1 AND (?2 IS NULL OR m.book=?2) AND m.id<?3
             ORDER BY m.id DESC LIMIT 41",crate::metadata::CATALOG),
        )?;
        let rows=query.query_map(params![uid,filter.book,filter.before.unwrap_or(i64::MAX)], |row| Ok(Bookmark {
            id:row.get(0)?,book:row.get(1)?,title:row.get(2)?,available:row.get(3)?,
            page:row.get(4)?,display_page:row.get(8)?,offset:row.get(5)?,quote:row.get(6)?,created_at:row.get(7)?,
        }))?;
        let mut items=rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let next=if items.len()>40 {items.pop(); items.last().map(|m| m.id)} else {None};
        Ok(Json(Batch {items,next}))
    }).await
}

pub async fn remove(
    State(store): State<Store>,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            db.execute(
                "DELETE FROM bookmarks WHERE id=? AND user_id=?",
                params![id, uid],
            )?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
