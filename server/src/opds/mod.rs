use crate::{
    auth::{digest, session, token, user},
    db::{Error, Result, Store},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::Response,
    routing::get,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub mod feed;
mod files;

pub fn routes() -> Router<Store> {
    Router::new()
        .route("/opds", get(feed::catalog))
        .route("/opds/", get(feed::catalog))
        .route("/opds/search.xml", get(feed::search))
        .route("/opds/books/{id}/content", get(files::content))
        .route("/opds/books/{id}/cover", get(files::cover))
        .layer(axum::middleware::map_response(
            |mut response: Response| async {
                let headers = response.headers_mut();
                headers.insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
                headers.append(header::VARY, "Authorization".parse().unwrap());
                if response.status() == StatusCode::UNAUTHORIZED {
                    response.headers_mut().insert(
                        header::WWW_AUTHENTICATE,
                        r#"Basic realm="Reader RS OPDS", charset="UTF-8""#.parse().unwrap(),
                    );
                }
                response
            },
        ))
}
pub fn public_url(config: Option<String>) -> Result<Option<String>> {
    let Some(value) = config.filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let url =
        reqwest::Url::parse(&value).map_err(|_| Error::bad("OPDS_PUBLIC_URL 需要完整目录地址"))?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.path().trim_end_matches('/').ends_with("/opds")
    {
        return Err(Error::bad(
            "OPDS_PUBLIC_URL 应以 /opds 结尾，且不包含账号、查询或片段",
        ));
    }
    Ok(Some(url.as_str().trim_end_matches('/').to_owned()))
}
fn denied() -> Error {
    Error(
        StatusCode::UNAUTHORIZED,
        "请使用外部阅读器的有效 OPDS 凭据".into(),
    )
}
fn missing() -> Error {
    Error(StatusCode::NOT_FOUND, "此书在当前目录中不可用".into())
}

#[derive(Clone)]
struct Client {
    id: String,
    hash: String,
}
impl Client {
    fn from(headers: &HeaderMap) -> Result<Self> {
        let (scheme, value) = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split_once(' '))
            .ok_or_else(denied)?;
        if !scheme.eq_ignore_ascii_case("basic") || value.len() > 192 {
            return Err(denied());
        }
        let raw = STANDARD.decode(value).map_err(|_| denied())?;
        let (id, secret) = std::str::from_utf8(&raw)
            .ok()
            .and_then(|v| v.split_once(':'))
            .ok_or_else(denied)?;
        if id.len() != 27 || !id.starts_with("rs-") || secret.len() != 64 {
            return Err(denied());
        }
        Ok(Self {
            id: id.to_owned(),
            hash: digest(secret.as_bytes()),
        })
    }
    fn owner(&self, db: &Connection) -> Result<i64> {
        db.query_row("SELECT c.user_id FROM opds_clients c JOIN users u ON u.id=c.user_id WHERE c.id=? AND c.password_digest=?
            AND c.expires>unixepoch() AND NOT EXISTS(SELECT 1 FROM suspended_users s WHERE s.user_id=c.user_id)", params![self.id,self.hash],|r|r.get(0)).optional()?.ok_or_else(denied)
    }
    fn book(&self, db: &Connection, id: &str) -> Result<i64> {
        let uid = self.owner(db)?;
        if !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM opds_shelf WHERE user_id=? AND book=? AND visible)",
            params![uid, id],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(missing());
        }
        Ok(uid)
    }
}
pub async fn clients(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move|db|{
        let uid=user(db,&key)?.id;
        let mut q=db.prepare("SELECT id,name,created_at,expires FROM opds_clients WHERE user_id=? AND expires>unixepoch() ORDER BY created_at DESC,rowid DESC")?;
        let rows=q.query_map([uid],|r|Ok(json!({"username":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"createdAt":r.get::<_,i64>(2)?,"expires":r.get::<_,i64>(3)?})))?;
        Ok(Json(json!({"clients":rows.collect::<rusqlite::Result<Vec<_>>>()?})))
    }).await.map(|mut data|{data.0["url"]=json!(store.opds_public_url.as_deref().unwrap_or("opds"));data})
}
#[derive(Deserialize)]
pub struct NewClient {
    name: String,
}
pub async fn create(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<NewClient>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=user(&tx,&key)?.id;
        let name=input.name.trim();
        if name.is_empty() || name.chars().count()>80 || name.chars().any(char::is_control){return Err(Error::bad("请输入 1 至 80 字的客户端名称"))}
        tx.execute("DELETE FROM opds_clients WHERE expires<=unixepoch()",[])?;
        let count:i64=tx.query_row("SELECT count(*) FROM opds_clients WHERE user_id=?",[uid],|r|r.get(0))?;
        if count>=20{return Err(Error::conflict("每个账号可连接 20 个客户端，请先撤销不用的凭据"))}
        let id=format!("rs-{}",&token()[..24]);
        let password=token();
        let expires:i64=tx.query_row("INSERT INTO opds_clients VALUES(?,?,?,?,unixepoch(),unixepoch()+31536000) RETURNING expires",
            params![id,uid,name,digest(password.as_bytes())],|r|r.get(0))?;
        tx.commit()?;
        Ok(Json(json!({"name":name,"username":id,"password":password,"expires":expires})))
    }).await
}
pub async fn revoke(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            if db.execute(
                "DELETE FROM opds_clients WHERE id=? AND user_id=?",
                params![id, uid],
            )? == 0
            {
                return Err(Error(StatusCode::NOT_FOUND, "客户端凭据不存在".into()));
            }
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
#[derive(Deserialize)]
pub struct Sharing {
    visible: bool,
}
pub async fn visibility(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Sharing>,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            if !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM opds_shelf WHERE user_id=? AND book=?)",
                params![uid, id],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(missing());
            }
            if input.visible {
                tx.execute(
                    "DELETE FROM opds_hidden WHERE user_id=? AND book=?",
                    params![uid, id],
                )?;
            } else {
                tx.execute(
                    "INSERT OR IGNORE INTO opds_hidden VALUES(?,?)",
                    params![uid, id],
                )?;
            }
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
