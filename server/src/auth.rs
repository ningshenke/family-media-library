pub(crate) mod password;
pub(crate) mod registration;
use crate::db::{Error, Result, Store};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rand::{RngCore, rngs::OsRng};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

pub(crate) fn preference_owner(db: &Connection, id: i64) -> Result<String> {
    let instance: String = db.query_row(
        "SELECT value FROM instance_identity WHERE singleton=1",
        [],
        |row| row.get(0),
    )?;
    Ok(format!("{instance}/{id}"))
}

pub fn digest(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
pub(crate) fn token() -> String {
    let mut secret = [0; 32];
    OsRng.fill_bytes(&mut secret);
    hex::encode(secret)
}
fn denied() -> Error {
    Error(StatusCode::UNAUTHORIZED, "请重新登录或核对凭据".into())
}
#[derive(Serialize)]
pub struct User {
    pub id: i64,
    pub name: String,
    pub admin: bool,
}
impl User {
    pub fn require_admin(&self) -> Result<()> {
        if self.admin {
            Ok(())
        } else {
            Err(Error(StatusCode::FORBIDDEN, "需要管理员权限".into()))
        }
    }
}
pub fn session(headers: &HeaderMap) -> Result<String> {
    let value = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|v| v.len() == 64)
        .ok_or_else(denied)?;
    Ok(digest(value.as_bytes()))
}
pub fn user(db: &Connection, key: &str) -> Result<User> {
    db.query_row("SELECT u.id,u.name,u.admin FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.digest=? AND s.expires>unixepoch()", [key],
        |r| Ok(User{id:r.get(0)?,name:r.get(1)?,admin:r.get(2)?})).optional()?.ok_or_else(denied)
}
pub async fn setup_code(store: &Store) -> Result<String> {
    store
        .work(|db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if has_users(&tx)? {
                return Err(Error::conflict("管理员已创建"));
            }
            let code = token();
            tx.execute(
                "INSERT OR REPLACE INTO setup VALUES(1,?,unixepoch()+900)",
                [digest(code.as_bytes())],
            )?;
            tx.commit()?;
            Ok(code)
        })
        .await
}
fn has_users(db: &Connection) -> Result<bool> {
    Ok(db.query_row("SELECT EXISTS(SELECT 1 FROM users)", [], |r| r.get(0))?)
}
pub async fn status(State(store): State<Store>) -> Result<Json<registration::Policy>> {
    store.work(|db| Ok(Json(registration::policy(db)?))).await
}
#[derive(Deserialize)]
pub struct Credentials {
    name: String,
    password: String,
    #[serde(default)]
    code: String,
}
fn validate(c: &Credentials) -> Result<()> {
    if c.name.trim() != c.name
        || c.name.is_empty()
        || c.name.len() > 128
        || c.name.chars().any(char::is_control)
    {
        return Err(Error::bad("请填写有效的账号名（最多 128 字节）"));
    }
    validate_password(&c.password)
}
fn validate_password(password: &str) -> Result<()> {
    if password.len() > 512 || password.chars().count() < 10 {
        return Err(Error::bad("密码至少 10 个字符，最多 512 字节"));
    }
    Ok(())
}
fn hash(c: &Credentials) -> Result<String> {
    validate(c)?;
    derive_password(&c.password)
}
fn derive_password(password: &str) -> Result<String> {
    Argon2::default()
        .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
        .map(|p| p.to_string())
        .map_err(Error::internal)
}
fn verifies(stored: &str, password: &str) -> Result<bool> {
    let parsed = PasswordHash::new(stored).map_err(Error::internal)?;
    match Argon2::default().verify_password(password.as_bytes(), &parsed) {
        Ok(()) => Ok(true),
        Err(argon2::password_hash::Error::Password) => Ok(false),
        Err(err) => Err(Error::internal(err)),
    }
}
fn issue(db: &Connection, id: i64) -> Result<Json<Value>> {
    let secret = token();
    db.execute("DELETE FROM sessions WHERE expires<=unixepoch()", [])?;
    let inserted=db.execute(
        "INSERT INTO sessions SELECT ?,?,unixepoch()+2592000 WHERE NOT EXISTS(SELECT 1 FROM suspended_users WHERE user_id=?2)",
        params![digest(secret.as_bytes()), id],
    )?;
    if inserted == 0 {
        return Err(denied());
    }
    Ok(Json(json!({"token":secret})))
}
fn busy() -> Error {
    Error(
        StatusCode::TOO_MANY_REQUESTS,
        "尝试过于频繁，请稍后重试".into(),
    )
}
pub async fn setup(State(store): State<Store>, Json(c): Json<Credentials>) -> Result<Json<Value>> {
    let permit = store
        .passwords
        .clone()
        .try_acquire_owned()
        .map_err(|_| busy())?;
    store
        .work(move |db| {
            let _permit = permit;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if has_users(&tx)? {
                return Err(Error::conflict("管理员已创建"));
            }
            let ok: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM setup WHERE digest=? AND expires>unixepoch())",
                [digest(c.code.as_bytes())],
                |r| r.get(0),
            )?;
            if !ok {
                return Err(Error::bad("初始化码无效或已过期，请在服务器重新生成"));
            }
            tx.execute(
                "INSERT INTO users(name,password,admin) VALUES(?,?,1)",
                params![c.name, hash(&c)?],
            )?;
            let result = issue(&tx, tx.last_insert_rowid())?;
            tx.execute("DELETE FROM setup", [])?;
            tx.commit()?;
            Ok(result)
        })
        .await
}
fn limit_attempts(attempts: &std::sync::Mutex<Vec<Instant>>) -> Result<()> {
    let mut recent = attempts.lock().map_err(Error::internal)?;
    recent.retain(|t| t.elapsed() < Duration::from_secs(60));
    if recent.len() >= 30 {
        return Err(busy());
    }
    recent.push(Instant::now());
    Ok(())
}
fn insert_member(db: &Connection, name: &str, hashed: &str) -> Result<i64> {
    db.query_row("INSERT INTO users(name,password,admin) VALUES(?,?,0) ON CONFLICT(name) DO NOTHING RETURNING id",
        params![name,hashed], |row| row.get(0)).optional()?.ok_or_else(||Error::conflict("账号名已使用"))
}
pub async fn login(State(store): State<Store>, Json(c): Json<Credentials>) -> Result<Json<Value>> {
    let permit = store
        .passwords
        .clone()
        .try_acquire_owned()
        .map_err(|_| busy())?;
    limit_attempts(&store.attempts)?;
    store
        .work(move |db| {
            let _permit = permit;
            let entry: Option<(i64, String)> = db
                .query_row(
                    "SELECT id,password FROM users WHERE name=? AND id NOT IN(SELECT user_id FROM suspended_users)",
                    [&c.name],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (id, stored) = entry.ok_or_else(denied)?;
            if c.password.len()>512 || !verifies(&stored,&c.password)? {return Err(denied());}
            let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            // A password can be reset while Argon2 runs outside the SQLite write lock.
            if !tx.prepare("SELECT 1 FROM users WHERE id=? AND password=?")?.exists(params![id,stored])? {
                return Err(denied());
            }
            let result=issue(&tx,id)?;
            tx.commit()?;
            Ok(result)
        })
        .await
}
pub async fn member(
    State(store): State<Store>,
    h: HeaderMap,
    Json(c): Json<Credentials>,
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
            user(db, &key)?.require_admin()?;
            insert_member(db, &c.name, &hash(&c)?)?;
            Ok(Json(json!({"name":c.name})))
        })
        .await
}
pub async fn me(State(store): State<Store>, h: HeaderMap) -> Result<Json<User>> {
    let key = session(&h)?;
    store.work(move |db| Ok(Json(user(db, &key)?))).await
}
pub async fn logout(State(store): State<Store>, h: HeaderMap) -> Result<StatusCode> {
    let key = session(&h)?;
    store
        .work(move |db| {
            db.execute("DELETE FROM sessions WHERE digest=?", [key])?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}

pub async fn members(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db| {
        user(db,&key)?.require_admin()?;
        let mut q=db.prepare("SELECT u.id,u.name,s.user_id IS NULL FROM users u LEFT JOIN suspended_users s ON s.user_id=u.id WHERE NOT u.admin ORDER BY u.name,u.id")?;
        let rows=q.query_map([],|r| Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"enabled":r.get::<_,bool>(2)?})))?;
        Ok(Json(json!({"members":rows.collect::<rusqlite::Result<Vec<_>>>()?})))
    }).await
}

#[derive(Deserialize)]
pub struct Access {
    enabled: bool,
}
pub async fn access(
    State(store): State<Store>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<Access>,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            if !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM users WHERE id=? AND NOT admin)",
                [id],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(Error::bad("请选择普通成员"));
            }
            if input.enabled {
                tx.execute("DELETE FROM suspended_users WHERE user_id=?", [id])?;
            } else {
                tx.execute("INSERT OR IGNORE INTO suspended_users VALUES(?)", [id])?;
            }
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
