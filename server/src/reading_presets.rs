//! Saved text layouts are personal. Applying a layout is local to the device.
use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Layout {
    paper: String,
    size: u8,
    face: String,
    leading: f64,
    gap: f64,
    indent: u8,
    tracking: f64,
    inset: u8,
}

impl Layout {
    fn valid(&self) -> bool {
        matches!(self.paper.as_str(), "paper" | "warm" | "green" | "night")
            && (15..=34).contains(&self.size)
            && matches!(self.face.as_str(), "serif" | "sans")
            && [1.55, 1.85, 2.2].contains(&self.leading)
            && [0., 0.4, 0.8].contains(&self.gap)
            && matches!(self.indent, 0 | 2)
            && [0., 0.05, 0.1].contains(&self.tracking)
            && matches!(self.inset, 0 | 3 | 7)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    owner: String,
    slot: String,
    revision: String,
    layout: Layout,
}

fn owner(db: &Connection, id: i64) -> Result<String> {
    let instance: String = db.query_row(
        "SELECT value FROM instance_identity WHERE singleton=1",
        [],
        |row| row.get(0),
    )?;
    Ok(format!("{instance}/{id}"))
}

fn snapshot(db: &Connection, id: i64) -> Result<Json<Value>> {
    let mut statement = db.prepare(
        "SELECT slot, revision, layout FROM reading_presets WHERE user_id=? ORDER BY slot",
    )?;
    let mut rows = statement.query([id])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let layout: Layout =
            serde_json::from_str(&row.get::<_, String>(2)?).map_err(Error::internal)?;
        items.push(json!({"slot":row.get::<_,String>(0)?, "revision":row.get::<_,String>(1)?, "layout":layout}));
    }
    Ok(Json(json!({"owner":owner(db,id)?, "items":items})))
}

pub async fn list(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db| snapshot(db, user(db, &key)?.id)).await
}

pub async fn save(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(change): Json<Change>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db| save_layout(db, &key, change)).await
}

fn save_layout(db: &mut Connection, key: &str, change: Change) -> Result<Json<Value>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let id = user(&tx, key)?.id;
    if owner(&tx, id)? != change.owner {
        return Err(Error::conflict("家庭库或账号已切换，请重新登录。"));
    }
    if !matches!(change.slot.as_str(), "day" | "night" | "long") || !change.layout.valid() {
        return Err(Error::bad("排版方案的参数不受支持。"));
    }
    let prior: Option<(String, String)> = tx
        .query_row(
            "SELECT revision, layout FROM reading_presets WHERE user_id=? AND slot=?",
            params![id, change.slot],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let encoded = serde_json::to_string(&change.layout).map_err(Error::internal)?;
    // Retrying an acknowledged save after a lost response is harmless.
    // A random revision also distinguishes diverging backup histories.
    if prior.as_ref().is_none_or(|(_, value)| value != &encoded) {
        if prior.as_ref().map_or("", |(rev, _)| rev.as_str()) != change.revision {
            return Err(Error::conflict("另一台设备已修改这套排版。"));
        }
        tx.execute(
                "INSERT INTO reading_presets(user_id,slot,revision,layout) VALUES(?,?,lower(hex(randomblob(16))),?)
                 ON CONFLICT(user_id,slot) DO UPDATE SET revision=excluded.revision,layout=excluded.layout",
                params![id,change.slot,encoded],
            )?;
    }
    let result = snapshot(&tx, id)?;
    tx.commit()?;
    Ok(result)
}
