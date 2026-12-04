use super::{
    Credentials, busy, digest, hash, insert_member, issue, limit_attempts, session, token, user,
    validate,
};
use crate::db::{Error, Result, Store};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Policy {
    pub needs_setup: bool,
    pub registration_mode: String,
    pub registration_open: bool,
    pub invitation_required: bool,
}
pub(crate) fn policy(db: &Connection) -> Result<Policy> {
    let (initialized, mode): (bool, String) = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM users), mode FROM registration_policy WHERE id=1",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(Policy {
        needs_setup: !initialized,
        registration_open: initialized && mode != "closed",
        invitation_required: initialized && mode == "invite",
        registration_mode: mode,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Signup {
    #[serde(flatten)]
    credentials: Credentials,
    #[serde(default)]
    invite_code: String,
}
fn invalid_invite() -> Error {
    Error::bad("邀请码无效、已过期、已停用或名额已用完")
}
fn eligible(db: &Connection, code: &str) -> Result<Option<i64>> {
    let policy = policy(db)?;
    if !policy.registration_open {
        return Err(Error(StatusCode::FORBIDDEN, "当前未开放成员注册".into()));
    }
    if !policy.invitation_required {
        return Ok(None);
    }
    if code.is_empty() {
        return Err(Error::bad("请填写邀请码"));
    }
    if code.len() != 32 {
        return Err(invalid_invite());
    }
    db.query_row(
        "SELECT id FROM registration_invites WHERE digest=? AND disabled=0
        AND expires_at>unixepoch() AND used_count<max_uses",
        [digest(code.as_bytes())],
        |r| r.get(0),
    )
    .optional()?
    .map(Some)
    .ok_or_else(invalid_invite)
}
pub async fn register(
    State(store): State<Store>,
    Json(input): Json<Signup>,
) -> Result<Json<Value>> {
    validate(&input.credentials)?;
    limit_attempts(&store.signup_attempts)?;
    let permit = store
        .passwords
        .clone()
        .try_acquire_owned()
        .map_err(|_| busy())?;
    store
        .work(move |db| {
            let _permit = permit;
            eligible(db, &input.invite_code)?;
            let password = hash(&input.credentials)?;
            // Re-read the policy and claim the last use under the same write lock as account creation.
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if let Some(id) = eligible(&tx, &input.invite_code)? {
                let count = tx.execute(
                    "UPDATE registration_invites SET used_count=used_count+1
                WHERE id=? AND disabled=0 AND expires_at>unixepoch() AND used_count<max_uses",
                    [id],
                )?;
                if count != 1 {
                    return Err(invalid_invite());
                }
            }
            let id = insert_member(&tx, &input.credentials.name, &password)?;
            let result = issue(&tx, id)?;
            tx.commit()?;
            Ok(result)
        })
        .await
}

#[derive(Deserialize)]
pub struct Setting {
    mode: String,
}
pub async fn configure(
    State(store): State<Store>,
    h: HeaderMap,
    Json(s): Json<Setting>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            if !matches!(s.mode.as_str(), "closed" | "invite" | "open") {
                return Err(Error::bad("注册策略无效"));
            }
            tx.execute(
                "UPDATE registration_policy SET mode=? WHERE id=1",
                [&s.mode],
            )?;
            tx.commit()?;
            Ok(Json(json!({"mode":s.mode})))
        })
        .await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Invitation {
    label: String,
    max_uses: u32,
    days: u32,
}

const FIELDS: &str = "id,label,max_uses,used_count,created_at,expires_at,disabled";
fn invitation(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"id": row.get::<_,i64>(0)?, "label":row.get::<_,String>(1)?, "maxUses":row.get::<_,i64>(2)?,
        "usedCount":row.get::<_,i64>(3)?, "createdAt":row.get::<_,i64>(4)?, "expiresAt":row.get::<_,i64>(5)?,
        "disabled":row.get::<_,bool>(6)?}),
    )
}
pub async fn list(State(store): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            user(&tx, &key)?.require_admin()?;
            let mode = policy(&tx)?.registration_mode;
            let mut q = tx.prepare(&format!(
                "SELECT {FIELDS} FROM registration_invites ORDER BY id DESC"
            ))?;
            let invites = q
                .query_map([], invitation)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(Json(json!({"mode":mode,"invites":invites})))
        })
        .await
}
pub async fn create(
    State(store): State<Store>,
    h: HeaderMap,
    Json(input): Json<Invitation>,
) -> Result<(StatusCode, Json<Value>)> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            let label = input.label.trim();
            if label.chars().count() > 80
                || label.chars().any(char::is_control)
                || !(1..=1000).contains(&input.max_uses)
                || !(1..=365).contains(&input.days)
            {
                return Err(Error::bad("备注限 80 字，名额为 1–1000，有效期为 1–365 天"));
            }
            let code = token()[..32].to_owned();
            let item = tx.query_row(
                &format!(
                    "INSERT INTO registration_invites(digest,label,max_uses,expires_at)
            VALUES(?,?,?,unixepoch()+86400*?) RETURNING {FIELDS}"
                ),
                params![digest(code.as_bytes()), label, input.max_uses, input.days],
                invitation,
            )?;
            tx.commit()?;
            Ok((
                StatusCode::CREATED,
                Json(json!({"code":code,"invite":item})),
            ))
        })
        .await
}
pub async fn disable(
    State(store): State<Store>,
    h: HeaderMap,
    Path(id): Path<i64>,
) -> Result<StatusCode> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            if tx.execute(
                "UPDATE registration_invites SET disabled=1 WHERE id=?",
                [id],
            )? == 0
            {
                return Err(Error(StatusCode::NOT_FOUND, "邀请码不存在".into()));
            }
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
