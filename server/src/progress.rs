use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    library::available,
    locator::Locator,
};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub struct Position {
    #[serde(flatten)]
    at: Locator,
    revision: i64,
    #[serde(rename = "imageY")]
    image_y: Option<u32>,
}

#[derive(Serialize)]
pub struct Revision {
    revision: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Visit {
    page: u32,
    offset: u32,
    revision: i64,
    saved_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_y: Option<u32>,
}

pub async fn save(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
    Json(position): Json<Position>,
) -> Result<Json<Revision>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            available(&tx, uid, &book)?;
            position.at.checked_body(&tx, &book)?;
            if let Some(y) = position.image_y {
                let supported: bool = tx.query_row(
                    "SELECT format IN ('pdf','cbz','comic-dir') FROM books WHERE id=?",
                    [&book],
                    |r| r.get(0),
                )?;
                if !supported || y >= 10000 || position.at.offset != 0 {
                    return Err(Error::bad("图页位置无效"));
                }
            }
            let revision = write(&tx, uid, &book, position.at, position.revision)?;
            if let Some(y) = position.image_y {
                tx.execute(
                    "INSERT INTO comic_positions(user_id,book,revision,image_y) VALUES(?,?,?,?)",
                    params![uid, book, revision, y],
                )?;
            }
            tx.commit()?;
            Ok(Json(Revision { revision }))
        })
        .await
}

pub async fn history(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Vec<Visit>>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            available(db, uid, &book)?;
            let mut query = db.prepare(
                "SELECT page,revision,saved_at,offset,image_y FROM progress_history
             LEFT JOIN comic_positions USING(user_id,book,revision)
             WHERE user_id=? AND book=? ORDER BY revision DESC LIMIT 50",
            )?;
            let rows = query.query_map(params![uid, book], |r| {
                Ok(Visit {
                    page: r.get(0)?,
                    revision: r.get(1)?,
                    saved_at: r.get(2)?,
                    image_y: r.get(4)?,
                    offset: r.get(3)?,
                })
            })?;
            Ok(Json(rows.collect::<rusqlite::Result<Vec<_>>>()?))
        })
        .await
}
pub(crate) fn write(
    tx: &rusqlite::Transaction<'_>,
    uid: i64,
    book: &str,
    at: Locator,
    expected: i64,
) -> Result<i64> {
    let current: i64 = tx
        .query_row(
            "SELECT revision FROM progress WHERE user_id=? AND book=?",
            params![uid, book],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0);
    if current != expected {
        return Err(Error::conflict(
            "另一客户端已保存新位置，请重新打开书籍以接续阅读",
        ));
    }
    let revision = current + 1;
    tx.execute(
            "INSERT INTO progress(user_id,book,page,revision,offset,updated_at) VALUES(?,?,?,?,?,CAST(unixepoch('subsec')*1000 AS INTEGER))
             ON CONFLICT(user_id,book) DO UPDATE SET page=excluded.page,revision=excluded.revision,offset=excluded.offset,updated_at=excluded.updated_at",
            params![uid,book,at.page,revision,at.offset],
        )?;
    tx.execute(
            "INSERT INTO progress_history(user_id,book,page,revision,offset,saved_at) VALUES(?,?,?,?,?,unixepoch())",
            params![uid,book,at.page,revision,at.offset],
        )?;
    tx.execute(
        "DELETE FROM progress_history WHERE user_id=? AND book=? AND revision<=?",
        params![uid, book, revision - 50],
    )?;
    Ok(revision)
}
