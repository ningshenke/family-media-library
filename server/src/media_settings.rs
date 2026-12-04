use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    read_embedded_subtitles: bool,
}

pub fn enabled(db: &Connection) -> Result<bool> {
    Ok(db.query_row(
        "SELECT embedded_subtitles FROM media_settings WHERE singleton=1",
        [],
        |r| r.get(0),
    )?)
}

pub fn require_subtitles(db: &Connection) -> Result<()> {
    if enabled(db)? {
        Ok(())
    } else {
        Err(Error(StatusCode::FORBIDDEN, "管理员已关闭内嵌字幕".into()))
    }
}

pub async fn get(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Settings>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            user(db, &key)?.require_admin()?;
            Ok(Json(Settings {
                read_embedded_subtitles: enabled(db)?,
            }))
        })
        .await
}

pub async fn update(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(settings): Json<Settings>,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            tx.execute(
                "UPDATE media_settings SET embedded_subtitles=? WHERE singleton=1",
                [settings.read_embedded_subtitles],
            )?;
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
