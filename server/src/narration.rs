//! A native reader may read and checkpoint a single book while its original login remains valid.
use crate::{
    activity, auth, corrections,
    db::{Error, Result, Store},
    library::available,
    locator::Locator,
    progress,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

#[derive(Clone)]
struct Grant {
    session: String,
    book: String,
    corrections: i64,
    until: Option<Locator>,
    expires: Instant,
}

#[derive(Default)]
pub(crate) struct Grants(Mutex<HashMap<String, Grant>>);

impl Grants {
    fn issue(&self, grant: Grant) -> Result<String> {
        let mut grants = self.0.lock().map_err(Error::internal)?;
        let now = Instant::now();
        grants.retain(|_, g| g.expires > now && g.session != grant.session);
        if grants.len() >= 4096 {
            return Err(Error(
                StatusCode::SERVICE_UNAVAILABLE,
                "朗读会话已满，请稍后重试".into(),
            ));
        }
        let secret = auth::token();
        grants.insert(auth::digest(secret.as_bytes()), grant);
        Ok(secret)
    }
    fn get(&self, headers: &HeaderMap) -> Result<Grant> {
        let digest = auth::session(headers)?;
        self.0
            .lock()
            .map_err(Error::internal)?
            .get(&digest)
            .filter(|g| g.expires > Instant::now())
            .cloned()
            .ok_or_else(|| {
                Error(
                    StatusCode::UNAUTHORIZED,
                    "请重新从阅读页开启后台朗读".into(),
                )
            })
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    #[serde(flatten)]
    at: Locator,
    revision: i64,
    correction_revision: i64,
    until: Option<Locator>,
}
#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct Cursor {
    page: u32,
    view_offset: u32,
}
#[derive(Deserialize)]
pub struct Request {
    cursor: Cursor,
    revision: i64,
}

fn position(db: &Connection, uid: i64, book: &str) -> Result<(Locator, i64)> {
    Ok(db
        .query_row(
            "SELECT page,offset,revision FROM progress WHERE user_id=? AND book=?",
            params![uid, book],
            |r| {
                Ok((
                    Locator {
                        page: r.get(0)?,
                        offset: r.get(1)?,
                    },
                    r.get(2)?,
                ))
            },
        )
        .optional()?
        .unwrap_or_default())
}
fn conflict() -> Error {
    Error::conflict("阅读位置已在另一端更改，请从书房重新打开")
}
impl Grant {
    fn reader(&self, db: &Connection) -> Result<i64> {
        let uid = auth::user(db, &self.session)?.id;
        available(db, uid, &self.book)?;
        if corrections::revision(db, uid, &self.book)? != self.corrections {
            return Err(Error::conflict("个人正文已修改，请重新开启后台朗读"));
        }
        Ok(uid)
    }
}

pub async fn start(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Start>,
) -> Result<Json<Value>> {
    let grant = Grant {
        session: auth::session(&headers)?,
        book,
        corrections: input.correction_revision,
        until: input.until,
        expires: Instant::now() + Duration::from_secs(12 * 3600),
    };
    let cache = store.narration.clone();
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = grant.reader(&tx)?;
            if position(&tx, uid, &grant.book)?.1 != input.revision {
                return Err(conflict());
            }
            input.at.checked_body(&tx, &grant.book)?;
            let page =
                corrections::project_page(&tx, uid, &grant.book, input.at.page, grant.corrections)?;
            let cursor = Cursor {
                page: input.at.page,
                view_offset: page.view(input.at.offset),
            };
            let title = crate::metadata::effective_title(&tx, uid, &grant.book)?;
            let control = cache.issue(grant)?;
            Ok(Json(
                json!({"control":control,"cursor":cursor,"revision":input.revision,"title":title}),
            ))
        })
        .await
}

fn next_page(db: &Connection, book: &str, page: u32) -> Result<Option<u32>> {
    if book.starts_with("net-") {
        return Ok(db.query_row("SELECT slot FROM network_chapters WHERE book=?1 AND ordering>(SELECT ordering FROM network_chapters WHERE book=?1 AND slot=?2) ORDER BY ordering LIMIT 1",
            params![book,page],|r|r.get(0)).optional()?);
    }
    if crate::epub::image_publication(db, book)? {
        return Ok(db.query_row("SELECT n.value FROM epub_layouts e,json_each(e.page_order) p,json_each(e.page_order) n WHERE e.book=? AND p.value=? AND n.key=p.key+1",
            params![book,page],|r|r.get(0)).optional()?);
    }
    Ok(db.query_row(
        "SELECT min(number) FROM pages WHERE book=? AND number>?",
        params![book, page],
        |r| r.get(0),
    )?)
}

pub async fn passage(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<Request>,
) -> Result<Json<Value>> {
    let grant = store.narration.get(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = grant.reader(&tx)?;
            if position(&tx, uid, &grant.book)?.1 != input.revision {
                return Err(conflict());
            }
            let cursor = input.cursor;
            let page =
                corrections::project_page(&tx, uid, &grant.book, cursor.page, grant.corrections)?;
            let chars: Vec<char> = page.text.chars().collect();
            let limit = grant
                .until
                .filter(|at| at.page == cursor.page)
                .map(|at| page.view(at.offset) as usize)
                .unwrap_or(chars.len())
                .min(chars.len());
            let mut start = cursor.view_offset as usize;
            if start > chars.len() {
                return Err(Error::bad("朗读位置超出页尾"));
            }
            while start < limit && chars[start].is_whitespace() {
                start += 1;
            }
            if start >= limit {
                let next = if grant.until.is_some_and(|at| at.page == cursor.page) {
                    None
                } else {
                    next_page(&tx, &grant.book, cursor.page)?
                        .filter(|n| {
                            !grant
                                .until
                                .is_some_and(|at| at.page == *n && at.offset == 0)
                        })
                        .map(|page| Cursor {
                            page,
                            view_offset: 0,
                        })
                };
                return Ok(Json(json!({"next":next})));
            }
            let mut end = start;
            while end < limit && end - start < 220 {
                let c = chars[end];
                end += 1;
                if "。！？；.!?;\n".contains(c) {
                    while end < limit
                        && end - start < 240
                        && "。！？.!?」』”’）)\"".contains(chars[end])
                    {
                        end += 1;
                    }
                    break;
                }
            }
            Ok(Json(
                json!({"text":chars[start..end].iter().collect::<String>(),
            "at":Locator{page:cursor.page,offset:page.source(start as u32,false)},
            "next":Cursor{page:cursor.page,view_offset:end as u32}}),
            ))
        })
        .await
}
#[derive(Deserialize)]
pub struct Checkpoint {
    at: Locator,
    revision: i64,
}

pub async fn checkpoint(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<Checkpoint>,
) -> Result<Json<Value>> {
    let grant = store.narration.get(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = grant.reader(&tx)?;
            let (current, revision) = position(&tx, uid, &grant.book)?;
            input.at.checked_body(&tx, &grant.book)?;
            let same =
                revision > 0 && current.page == input.at.page && current.offset == input.at.offset;
            if revision != input.revision
                && !(same && input.revision.checked_add(1) == Some(revision))
            {
                return Err(conflict());
            }
            let revision = if same {
                revision
            } else {
                progress::write(&tx, uid, &grant.book, input.at, revision)?
            };
            tx.commit()?;
            Ok(Json(json!({"revision":revision})))
        })
        .await
}
pub async fn time(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<activity::AudioBatch>,
) -> Result<Json<Value>> {
    let grant = store.narration.get(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = grant.reader(&tx)?;
            activity::reading_time(&tx, uid, &grant.book, input)?;
            tx.commit()?;
            Ok(Json(json!({"saved":true})))
        })
        .await
}
