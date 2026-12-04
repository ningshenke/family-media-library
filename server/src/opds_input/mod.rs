use crate::{
    auth::{self, session, user},
    db::{Error, Result, Store},
    outbound::http_url,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
};
use reqwest::Url;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::Semaphore;

mod catalog;
mod fetch;
mod import;
use fetch::{Remote, Target};

pub(crate) struct Input {
    client: reqwest::Client,
    key: ring::aead::LessSafeKey,
    slots: Arc<Semaphore>,
}
impl Input {
    pub fn new() -> Result<Self> {
        use ring::aead::{AES_256_GCM, LessSafeKey, UnboundKey};
        let k = rand::random::<[u8; 32]>();
        let key = LessSafeKey::new(
            UnboundKey::new(&AES_256_GCM, &k)
                .map_err(|_| Error::internal("OPDS 会话密钥初始化失败"))?,
        );
        Ok(Self {
            client: crate::outbound::opds_client()?,
            key,
            slots: Arc::new(Semaphore::new(4)),
        })
    }
}
pub fn routes() -> Router<Store> {
    Router::new()
        .route("/api/v1/opds/sources", get(list).post(create))
        .route("/api/v1/opds/sources/{id}", put(toggle).delete(remove))
        .route("/api/v1/opds/sources/{id}/login", put(login))
        .route("/api/v1/opds/sources/{id}/browse", post(browse))
        .route("/api/v1/opds/sources/{id}/acquire", post(import::acquire))
        .layer(axum::extract::DefaultBodyLimit::max(32768))
}
#[derive(Deserialize)]
pub struct Definition {
    name: String,
    url: String,
    #[serde(default)]
    origins: Vec<String>,
}
#[derive(Deserialize)]
pub struct Enabled {
    enabled: bool,
}
#[derive(Deserialize)]
pub struct Login {
    username: String,
    password: String,
}
#[derive(Deserialize, Default)]
pub struct Browse {
    #[serde(default)]
    cursor: String,
    #[serde(default)]
    query: String,
}
#[derive(Deserialize)]
pub struct Acquire {
    reference: String,
}
fn missing() -> Error {
    Error(StatusCode::NOT_FOUND, "外部目录不存在或已停用".into())
}
fn invalid() -> Error {
    Error::conflict("目录或凭据已变更，请重新打开目录")
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_secs()
}
async fn list(State(s): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db|{
        let actor=user(db,&key)?;
        let mut q=db.prepare("SELECT s.id,s.name,s.url,s.origins,s.enabled,l.username FROM opds_sources s LEFT JOIN opds_logins l ON l.source=s.id AND l.user_id=?1 WHERE s.enabled OR ?2 ORDER BY s.name,s.id")?;
        let rows=q.query_map(params![actor.id,actor.admin],|r|{
            let origins:Vec<String>=crate::metadata::decode(r.get(3)?)?;
            Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"url":r.get::<_,String>(2)?,"origins":origins,"enabled":r.get::<_,bool>(4)?,"username":r.get::<_,Option<String>>(5)?}))
        })?;Ok(Json(json!(rows.collect::<rusqlite::Result<Vec<_>>>()?)))
    }).await
}
async fn create(
    State(s): State<Store>,
    h: HeaderMap,
    Json(d): Json<Definition>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction()?;
        user(&tx, &key)?.require_admin()?;
        let name = d.name.trim();
        let url = http_url(d.url.trim())?;
        if url.fragment().is_some()
            || name.is_empty()
            || name.chars().count() > 100
            || name.chars().any(char::is_control)
            || d.origins.len() > 12
        {
            return Err(Error::bad("请核对目录名称、地址和额外下载站点"));
        }
        let mut origins = Vec::new();
        for raw in d.origins {
            let u = http_url(raw.trim())?;
            if u.path() != "/" || u.query().is_some() || u.fragment().is_some() {
                return Err(Error::bad("额外下载站点只填写协议、主机及端口"));
            }
            let site = u.origin().ascii_serialization();
            if !origins.contains(&site) {
                origins.push(site)
            }
        }
        let id = auth::token()[..24].to_owned();
        tx.execute(
            "INSERT INTO opds_sources(id,name,url,origins) VALUES(?,?,?,?)",
            params![id, name, url.as_str(), json!(origins).to_string()],
        )?;
        tx.commit()?;
        Ok(Json(json!({"id":id})))
    })
    .await
}
async fn toggle(
    State(s): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(d): Json<Enabled>,
) -> Result<StatusCode> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction()?;
        user(&tx, &key)?.require_admin()?;
        if tx.execute(
            "UPDATE opds_sources SET enabled=?,revision=revision+1 WHERE id=?",
            params![d.enabled, id],
        )? == 0
        {
            return Err(missing());
        }
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}
async fn remove(
    State(s): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<StatusCode> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction()?;
        user(&tx, &key)?.require_admin()?;
        if tx.execute("DELETE FROM opds_sources WHERE id=?", [id])? == 0 {
            return Err(missing());
        }
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}
async fn login(
    State(s): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(d): Json<Login>,
) -> Result<StatusCode> {
    let key = session(&h)?;
    s.work(move|db|{
        let tx=db.transaction()?;let config=remote(&tx,&key,&id)?;
        if d.username.len()>256||d.password.len()>1024||d.username.contains(':')||d.username.chars().chain(d.password.chars()).any(char::is_control)||d.username.is_empty()!=d.password.is_empty(){return Err(Error::bad("请同时填写目录用户名和密码，或同时清空"))}
        if d.username.is_empty(){tx.execute("DELETE FROM opds_logins WHERE source=? AND user_id=?",params![id,config.uid])?;}
        else{tx.execute("INSERT INTO opds_logins VALUES(?,?,?,?,?) ON CONFLICT(source,user_id) DO UPDATE SET username=excluded.username,password=excluded.password,generation=excluded.generation",params![id,config.uid,d.username,d.password,auth::token()])?;}
        tx.commit()?;Ok(StatusCode::NO_CONTENT)
    }).await
}
fn remote(db: &Connection, key: &str, id: &str) -> Result<Remote> {
    let uid = user(db, key)?.id;
    let data=db.query_row("SELECT url,origins,revision,username,password,coalesce(generation,'') FROM opds_sources s LEFT JOIN opds_logins l ON l.source=s.id AND l.user_id=?1 WHERE s.id=?2 AND s.enabled",params![uid,id],|r|Ok((r.get::<_,String>(0)?,crate::metadata::decode(r.get(1)?)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).optional()?.ok_or_else(missing)?;
    Ok(Remote {
        uid,
        id: id.into(),
        url: http_url(&data.0)?,
        origins: data.1,
        revision: data.2,
        username: data.3,
        password: data.4,
        generation: data.5,
    })
}
async fn context(s: &Store, key: &str, id: &str) -> Result<Remote> {
    let (key, id) = (key.to_owned(), id.to_owned());
    s.work(move |db| remote(db, &key, &id)).await
}
async fn browse(
    State(s): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(d): Json<Browse>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let cfg = context(&s, &key, &id).await?;
    let net = &s.opds_input;
    let _permit = net.permit()?;
    if d.query.chars().count() > 200 || (!d.query.is_empty() && !d.cursor.is_empty()) {
        return Err(Error::bad("请输入最多 200 字的搜索词，或选择目录链接"));
    }
    let url = if d.cursor.is_empty() {
        cfg.url.clone()
    } else {
        match net.read(&cfg, &d.cursor)? {
            Target::Feed { url } => http_url(&url)?,
            _ => return Err(invalid()),
        }
    };
    let (base, raw) = net.document(&cfg, url).await?;
    let mut page = catalog::parse(&raw)?;
    let mut base = base;
    if !d.query.trim().is_empty() {
        let link = page
            .search
            .ok_or_else(|| Error::bad("此目录未提供搜索，可按分类浏览"))?;
        let (parent, template) = if link.mime.contains("opensearchdescription+xml") {
            let (desc, raw) = net
                .document(&cfg, cfg.link(&base, &link.href, false)?)
                .await?;
            (desc, catalog::template(&raw)?)
        } else {
            (base, link.href)
        };
        let url = cfg.link(&parent, &catalog::expand(&template, d.query.trim())?, false)?;
        let (new, raw) = net.document(&cfg, url).await?;
        base = new;
        page = catalog::parse(&raw)?;
    }
    if !cfg.same(&context(&s, &key, &id).await?) {
        return Err(invalid());
    }
    let feed = |link: &catalog::Link| -> Result<String> {
        let u = cfg.link(&base, &link.href, false)?;
        net.seal(&cfg, Target::Feed { url: u.into() })
    };
    let nav: Vec<_> = page
        .nav
        .iter()
        .filter_map(|l| Some(json!({"title":l.title,"cursor":feed(l).ok()?})))
        .collect();
    let mut books = Vec::new();
    for b in page.entries {
        let mut options = Vec::new();
        for l in b.links {
            let Some(ext) = catalog::extension(&l.mime) else {
                continue;
            };
            let Ok(url) = cfg.link(&base, &l.href, true) else {
                continue;
            };
            let hash =
                b.id.strip_prefix("urn:sha256:")
                    .filter(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
                    .map(str::to_lowercase);
            let target = Target::File {
                url: url.into(),
                ext: ext.into(),
                title: b.title.chars().take(180).collect(),
                author: b.author.chars().take(250).collect(),
                hash,
            };
            options.push(json!({"format":ext,"reference":net.seal(&cfg,target)?}));
        }
        books.push(json!({"title":b.title,"author":b.author,"description":b.description,"options":options}));
    }
    Ok(Json(
        json!({"title":page.title,"navigation":nav,"books":books,"search":page.search.is_some(),"next":page.next.as_ref().map(feed).transpose()?}),
    ))
}
