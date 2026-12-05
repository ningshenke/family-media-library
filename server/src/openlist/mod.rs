use crate::{
    auth::{self, session, user},
    db::{Error, Result, Store},
    outbound::http_url,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

mod directory_nfo;
mod embedded;
pub(crate) mod listen;
pub(crate) mod offline;
pub(crate) mod organize;
mod range_probe;
mod remote;
mod season_index;
mod sidecars;
mod stream;
mod styled;
mod works;
pub(crate) use remote::Network;
pub(crate) use works::activity_work;
#[derive(Clone)]
struct Config {
    id: String,
    base: String,
    root: String,
    token: String,
    password: String,
    origins: Vec<String>,
    direct: bool,
    enabled: bool,
    revision: i64,
}
#[derive(Clone)]
struct File {
    id: String,
    path: String,
    name: String,
    mime: String,
    size: i64,
    modified: String,
}
const ACCESS: &str = "(l.enabled=1 AND (?2 OR l.shared=1 OR EXISTS(SELECT 1 FROM nas_members m WHERE m.library=l.id AND m.user_id=?1)))";
fn missing() -> Error {
    Error(StatusCode::NOT_FOUND, "目录或文件不可用".into())
}
fn changed() -> Error {
    Error::conflict("目录、权限或文件已更新，请重新打开")
}
fn busy() -> Error {
    Error(
        StatusCode::TOO_MANY_REQUESTS,
        "家庭存储正在处理其他请求，请稍后重试".into(),
    )
}
fn config(db: &Connection, id: &str) -> Result<Config> {
    db.query_row(
        "SELECT id,base,root,token,password,origins,direct,revision,enabled FROM nas_libraries WHERE id=?",
        [id],
        |r| {
            Ok(Config {
                id: r.get(0)?,
                base: r.get(1)?,
                root: r.get(2)?,
                token: r.get(3)?,
                password: r.get(4)?,
                origins: crate::metadata::decode(r.get(5)?)?,
                direct: r.get(6)?,
                revision: r.get(7)?,
                enabled: r.get(8)?,
            })
        },
    )
    .optional()?
    .ok_or_else(missing)
}
fn access(db: &Connection, key: &str, id: &str) -> Result<i64> {
    let a = user(db, key)?;
    if !db.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM nas_libraries l WHERE l.id=?3 AND {ACCESS})"),
        params![a.id, a.admin, id],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(missing());
    }
    Ok(a.id)
}
pub fn routes() -> Router<Store> {
    Router::new()
        .route(
            "/openlist.js",
            get(|| async { crate::javascript(include_str!("../../../web/openlist.js")) }),
        )
        .route(
            "/nas-works.js",
            get(|| async { crate::javascript(include_str!("../../../web/nas-works.js")) }),
        )
        .route(
            "/nas-sidecars.js",
            get(|| async { crate::javascript(include_str!("../../../web/nas-sidecars.js")) }),
        )
        .route("/api/v1/nas", get(list).post(create))
        .route("/api/v1/nas/{id}", put(update))
        .route("/api/v1/nas/{id}/scan", post(scan))
        .merge(works::routes())
        .merge(listen::routes())
        .merge(offline::routes())
        .merge(styled::routes())
        .route(
            "/api/v1/nas/{id}/files/{file}/embedded-subtitles",
            post(embedded::discover),
        )
        .route("/api/v1/nas/{id}/files", get(files))
        .route("/api/v1/nas/{id}/files/{file}/play", post(stream::issue))
        .route("/api/v1/nas/{id}/files/{file}/progress", put(stream::save))
        .route(
            "/api/v1/nas/{id}/files/{file}/sidecars/{asset}",
            get(sidecars::read),
        )
        .route("/api/v1/nas/play/{ticket}", get(stream::play))
        .layer(axum::extract::DefaultBodyLimit::max(32 * 1024))
        .layer(axum::middleware::map_response(
            |mut r: axum::response::Response| async move {
                r.headers_mut().insert(
                    axum::http::header::CACHE_CONTROL,
                    axum::http::HeaderValue::from_static("private, no-store"),
                );
                r
            },
        ))
}
async fn list(State(s): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let actor = user(db, &key)?;
        let sql = format!("SELECT id,name,shared,scanned FROM nas_libraries l
                           WHERE ?2 OR {ACCESS} ORDER BY name,id");
        let mut statement = db.prepare(&sql)?;
        let mut rows = statement.query(params![actor.id, actor.admin])?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let mut library = json!({
                "id": id, "name": row.get::<_,String>(1)?,
                "scanned": row.get::<_,Option<i64>>(3)?
            });
            if actor.admin {
                let cfg = config(db, &id)?;
                let mut members = db.prepare("SELECT u.name FROM nas_members m
                    JOIN users u ON u.id=m.user_id WHERE m.library=? ORDER BY u.name")?;
                let names = members.query_map([&id], |r| r.get::<_,String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                library["settings"] = json!({
                    "base":cfg.base, "root":cfg.root, "origins":cfg.origins, "enabled":cfg.enabled,
                    "hasToken":!cfg.token.is_empty(), "hasPassword":!cfg.password.is_empty(),
                    "shared":row.get::<_,bool>(2)?, "direct":cfg.direct, "revision":cfg.revision, "members":names
                });
            }
            result.push(library);
        }
        Ok(Json(json!(result)))
    }).await
}
#[derive(Deserialize)]
struct Definition {
    name: String,
    base: String,
    root: String,
    token: Option<String>,
    password: Option<String>,
    #[serde(default)]
    origins: Vec<String>,
    #[serde(default)]
    members: Vec<String>,
    #[serde(default)]
    shared: bool,
    #[serde(default)]
    direct: bool,
    enabled: bool,
    revision: Option<i64>,
}
async fn create(
    State(s): State<Store>,
    h: HeaderMap,
    Json(d): Json<Definition>,
) -> Result<Json<Value>> {
    configure(s, session(&h)?, None, d).await
}
async fn update(
    State(s): State<Store>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(d): Json<Definition>,
) -> Result<Json<Value>> {
    configure(s, session(&h)?, Some(id), d).await
}
async fn configure(
    s: Store,
    key: String,
    existing: Option<String>,
    d: Definition,
) -> Result<Json<Value>> {
    let before = s
        .work({
            let key = key.clone();
            let existing = existing.clone();
            move |db| {
                user(db, &key)?.require_admin()?;
                existing.map(|id| config(db, &id)).transpose()
            }
        })
        .await?;
    let url = http_url(d.base.trim())?;
    let root = d.root.trim_end_matches('/');
    let root = if root.is_empty() && d.root == "/" {
        "/"
    } else {
        root
    };
    if url.query().is_some()
        || url.fragment().is_some()
        || !remote::directory(root)
        || d.name.trim().is_empty()
        || d.name.len() > 240
        || d.name.chars().any(char::is_control)
        || d.origins.len() > 16
        || d.members.len() > 200
    {
        return Err(Error::bad("请核对名称、服务地址、绝对目录或共享成员"));
    }
    let base = url.as_str().trim_end_matches('/').to_owned();
    let root = root.to_owned();
    if let Some(old) = &before
        && (old.base != base || old.root != root || Some(old.revision) != d.revision)
    {
        return Err(changed());
    }
    let mut origins = Vec::new();
    for raw in d.origins {
        let u = http_url(raw.trim())?;
        if u.path() != "/" || u.query().is_some() || u.fragment().is_some() {
            return Err(Error::bad("额外下载站点只填写协议、主机和可选端口"));
        }
        origins.push(u.origin().ascii_serialization());
    }
    let check_remote = before.is_none()
        || d.token.is_some()
        || d.password.is_some()
        || before.as_ref().is_some_and(|old| !old.enabled && d.enabled);
    let c = Config {
        id: existing.unwrap_or_else(auth::token),
        base,
        root,
        origins,
        revision: before.as_ref().map_or(1, |c| c.revision + 1),
        direct: d.direct,
        enabled: d.enabled,
        token: d
            .token
            .or_else(|| before.as_ref().map(|x| x.token.clone()))
            .unwrap_or_default(),
        password: d
            .password
            .or_else(|| before.as_ref().map(|x| x.password.clone()))
            .unwrap_or_default(),
    };
    if c.token.len() > 4096
        || c.password.len() > 1024
        || c.token
            .chars()
            .chain(c.password.chars())
            .any(char::is_control)
    {
        return Err(Error::bad("凭据长度或格式无效"));
    }
    if check_remote {
        let _permit = s.nas.transfers.try_acquire().map_err(|_| busy())?;
        s.nas.validate(&c).await?;
    }
    s.work(move |db| {
        let tx = db.transaction()?;
        user(&tx, &key)?.require_admin()?;
        if before.is_some() && config(&tx, &c.id)?.revision != c.revision-1 {
            return Err(changed());
        }
        tx.execute(
            "INSERT INTO nas_libraries(id,name,base,root,token,password,origins,shared,enabled,direct,revision)
             VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
             name=excluded.name,token=excluded.token,password=excluded.password,origins=excluded.origins,
             shared=excluded.shared,enabled=excluded.enabled,direct=excluded.direct,revision=excluded.revision",
            params![c.id, d.name.trim(), c.base, c.root, c.token, c.password, json!(c.origins).to_string(),
                    d.shared, c.enabled, c.direct, c.revision],
        )?;
        tx.execute("DELETE FROM nas_members WHERE library=?", [&c.id])?;
        for name in d.members {
            let inserted = tx.execute(
                "INSERT OR IGNORE INTO nas_members(library,user_id) SELECT ?,id FROM users WHERE name=?",
                params![c.id, name],
            )?;
            if inserted != 1 { return Err(Error::bad("共享名单包含重复或不存在的成员")); }
        }
        tx.commit()?;
        Ok(Json(json!({"id":c.id})))
    }).await
}
async fn scan(State(s): State<Store>, h: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>> {
    let key = session(&h)?;
    let c = s
        .work({
            let key = key.clone();
            let id = id.clone();
            move |db| {
                user(db, &key)?.require_admin()?;
                access(db, &key, &id)?;
                config(db, &id)
            }
        })
        .await?;
    let _permit = s.nas.scans.try_acquire().map_err(|_| busy())?;
    let (snapshot, assets) =
        tokio::time::timeout(std::time::Duration::from_secs(600), s.nas.snapshot(&c))
            .await
            .map_err(|_| remote::unavailable())??;
    let metadata = directory_nfo::load(&s, &c, &snapshot, &assets).await?;
    s.work(move |db| {
        let tx = db.transaction()?;
        user(&tx, &key)?.require_admin()?;
        access(&tx, &key, &id)?;
        if config(&tx, &id)?.revision != c.revision {
            return Err(changed());
        }
        tx.execute("UPDATE nas_files SET available=0 WHERE library=?", [&id])?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO nas_files(id,library,path,name,mime,size,modified,available)
                 VALUES(?,?,?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET available=1",
            )?;
            for f in &snapshot {
                insert.execute(params![
                    f.id, id, f.path, f.name, f.mime, f.size, f.modified
                ])?;
            }
        }
        sidecars::index(&tx, &id, &snapshot, &assets)?;
        directory_nfo::cache(&tx, &id, &assets, metadata.updates)?;
        let groups = season_index::recognize(&tx, &c, &snapshot, &assets,&metadata.pending)?;
        let folders = directory_nfo::plan(&c, &snapshot, &assets, &groups);
        organize::rebuild(&tx, &id, &groups)?;
        let unread = directory_nfo::apply(&tx, &id, folders,&assets,&metadata.pending)?;
        tx.execute(
            "UPDATE nas_libraries SET scanned=unixepoch() WHERE id=?",
            [id],
        )?;
        tx.commit()?;
        Ok(Json(
            json!({"count":snapshot.len(),"unreadDirectoryInfo":unread,"pendingNfo":metadata.pending.len(),"invalidItemNfo":metadata.invalid_items}),
        ))
    })
    .await
}
#[derive(Deserialize, Default)]
struct Filter {
    #[serde(default)]
    offset: u32,
    #[serde(default)]
    query: String,
    folder: Option<String>,
}

async fn files(
    State(s): State<Store>,
    h: HeaderMap,
    Path(id): Path<String>,
    Query(f): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let folder = f.folder.as_deref().unwrap_or("");
    if f.query.len() > 512
        || folder.len() > 4096
        || (!folder.is_empty() && !folder.split('/').all(remote::component))
    {
        return Err(Error::bad("目录或搜索词无效"));
    }
    s.work(move |db| {
        let uid=access(db,&key,&id)?;
        let c=config(db,&id)?;
        let root=format!("{}/",c.root.trim_end_matches('/'));
        let folder=f.folder.as_deref().unwrap_or("");
        let browse=f.folder.is_some() && f.query.trim().is_empty();
        let prefix=if browse && !folder.is_empty() {format!("{root}{folder}/")} else {root.clone()};
        // Directory rows are derived from the same committed scan as the files.
        let mut stmt=db.prepare("WITH visible AS (
            SELECT f.id,f.name,f.path,f.mime,coalesce(p.position_ms,0) AS position,
                   substr(f.path,length(?3)+1) AS tail
            FROM nas_files f LEFT JOIN nas_progress p ON p.file=f.id AND p.user_id=?1
            WHERE f.library=?2 AND f.available=1 AND substr(f.path,1,length(?3))=?3
        ), entries AS (
            SELECT id,name,path,mime,position,0 AS dir FROM visible
            WHERE instr(lower(tail),lower(?4))>0 AND (NOT ?5 OR instr(tail,'/')=0)
            UNION ALL
            SELECT DISTINCT '',substr(tail,1,instr(tail,'/')-1),?3||substr(tail,1,instr(tail,'/')-1),'',0,1
            FROM visible WHERE ?5 AND instr(tail,'/')>0
        ) SELECT id,name,path,mime,position,dir FROM entries ORDER BY dir DESC,path COLLATE NOCASE,path LIMIT 51 OFFSET ?6")?;
        let rows=stmt.query_map(params![uid,id,prefix,f.query.trim(),browse,f.offset], |r| {
            let path:String=r.get(2)?;
            Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"path":path.strip_prefix(&root).unwrap_or(""),
                "mime":r.get::<_,String>(3)?,"positionMs":r.get::<_,i64>(4)?,"directory":r.get::<_,bool>(5)?}))
        })?;
        let mut items=rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let more=items.len()>50;
        items.truncate(50);
        Ok(Json(json!({"items":items,"more":more})))
    }).await
}
