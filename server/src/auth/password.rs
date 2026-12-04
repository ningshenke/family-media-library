use super::{
    busy, denied, derive_password, limit_attempts, session, user, validate_password, verifies,
};
use crate::db::{Error, Result, Store};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    current_password: String,
    new_password: String,
}
#[derive(Deserialize)]
pub struct Reset {
    password: String,
}

// Both writes belong to the caller's transaction. Media tickets and recovery handles
// reference sessions with ON DELETE CASCADE. OPDS devices have independent credentials.
fn replace(db: &Connection, id: i64, new_hash: &str) -> Result<()> {
    db.execute(
        "UPDATE users SET password=? WHERE id=?",
        params![new_hash, id],
    )?;
    db.execute("DELETE FROM sessions WHERE user_id=?", [id])?;
    Ok(())
}
fn stored(db: &Connection, id: i64) -> Result<String> {
    Ok(db.query_row("SELECT password FROM users WHERE id=?", [id], |r| r.get(0))?)
}

pub async fn change(
    State(store): State<Store>,
    h: HeaderMap,
    Json(input): Json<Change>,
) -> Result<(StatusCode, Json<Value>)> {
    let key = session(&h)?;
    validate_password(&input.new_password)?;
    let permit = store
        .passwords
        .clone()
        .try_acquire_owned()
        .map_err(|_| busy())?;
    let attempts = store.attempts.clone();
    let changed = store
        .work(move |db| {
            let _permit = permit;
            let actor = user(db, &key)?;
            limit_attempts(&attempts)?;
            let previous = stored(db, actor.id)?;
            if input.current_password.len() > 512 || !verifies(&previous, &input.current_password)?
            {
                return Ok(false);
            }
            let next = derive_password(&input.new_password)?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?;
            if stored(&tx, actor.id)? != previous {
                return Err(denied());
            }
            replace(&tx, actor.id, &next)?;
            tx.commit()?;
            Ok(true)
        })
        .await?;
    if !changed {
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(
                json!({"error":{"code":"BAD_CREDENTIALS","message":"当前密码不正确，请重新填写"}}),
            ),
        ));
    }
    Ok((StatusCode::OK, Json(json!({"ok":true}))))
}

fn authorize_reset(db: &Connection, key: &str, target: i64) -> Result<()> {
    let actor = user(db, key)?;
    actor.require_admin()?;
    if actor.id == target {
        return Err(Error::bad("修改自己的密码请使用个人书架的修改密码入口"));
    }
    let admin: Option<bool> = db
        .query_row("SELECT admin FROM users WHERE id=?", [target], |r| r.get(0))
        .optional()?;
    match admin {
        None => Err(Error(StatusCode::NOT_FOUND, "成员不存在".into())),
        Some(true) => Err(Error::bad("请选择普通成员")),
        Some(false) => Ok(()),
    }
}
pub async fn reset(
    State(store): State<Store>,
    h: HeaderMap,
    Path(target): Path<i64>,
    Json(input): Json<Reset>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let permit = store
        .passwords
        .clone()
        .try_acquire_owned()
        .map_err(|_| busy())?;
    store
        .work(move |db| {
            let _permit = permit;
            authorize_reset(db, &key, target)?;
            validate_password(&input.password)?;
            let next = derive_password(&input.password)?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            authorize_reset(&tx, &key, target)?;
            replace(&tx, target, &next)?;
            tx.commit()?;
            Ok(Json(json!({"ok":true})))
        })
        .await
}
