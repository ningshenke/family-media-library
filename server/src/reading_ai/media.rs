use super::{Config, generate, reserve};
use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    outbound::http_url,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

const WINDOW: usize = 240;
const BATCH: usize = 8;
const CATEGORIES: [&str; 5] = ["movie", "series", "music", "audiobook", "other"];
pub(super) fn routes() -> Router<Store> {
    Router::new()
        .route(
            "/media-classes.js",
            get(|| async { crate::javascript(include_str!("../../../web/media-classes.js")) }),
        )
        .route("/api/v1/media-classes", get(list).post(plan))
        .route("/api/v1/media-classes/{job}", get(show).delete(remove))
        .route("/api/v1/media-classes/{job}/batches/{batch}", post(send))
        .route("/api/v1/media-classes/{job}/review", post(review))
}
fn owner(db: &Connection, key: &str) -> Result<i64> {
    let u = user(db, key)?;
    u.require_admin()?;
    Ok(u.id)
}
fn owned(db: &Connection, uid: i64, id: i64) -> Result<(String, i64)> {
    db.query_row(
        "SELECT kind,config_revision FROM media_class_jobs WHERE owner=? AND id=?",
        params![uid, id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?
    .ok_or_else(|| Error(StatusCode::NOT_FOUND, "找不到此分类任务。".into()))
}
fn configured(c: &Config, revision: i64) -> Result<()> {
    if !c.allow_media {
        return Err(Error(
            StatusCode::FORBIDDEN,
            "请先在模型设置中允许管理员发送影音文件名。".into(),
        ));
    }
    if c.revision != revision {
        return Err(Error::conflict("模型设置已更改，请重新预览。"));
    }
    Ok(())
}
#[derive(Deserialize)]
struct History {
    before: Option<i64>,
}
async fn list(
    State(s): State<Store>,
    h: HeaderMap,
    Query(q): Query<History>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let uid = owner(db, &key)?;
        let mut st = db.prepare(
            "SELECT id,kind,folder,created FROM media_class_jobs WHERE owner=? AND id<? ORDER BY id DESC LIMIT 21"
        )?;
        let mut jobs = st.query_map(params![uid,q.before.unwrap_or(i64::MAX)], |r| {
            Ok(json!({
                "id":r.get::<_,i64>(0)?, "kind":r.get::<_,String>(1)?,
                "folder":r.get::<_,String>(2)?, "created":r.get::<_,i64>(3)?
            }))
        })?.collect::<rusqlite::Result<Vec<_>>>()?;
        let more = jobs.len()>20;
        jobs.truncate(20);
        Ok(Json(json!({"jobs":jobs,"more":more})))
    }).await
}
fn details(db: &Connection, id: i64) -> Result<Value> {
    let mut result = db.query_row(
        "SELECT kind,folder,origin,model,next_path FROM media_class_jobs WHERE id=?", [id], |r| {
            Ok(json!({"id":id, "kind":r.get::<_,String>(0)?, "folder":r.get::<_,String>(1)?,
                "origin":r.get::<_,String>(2)?,"model":r.get::<_,String>(3)?,"next":r.get::<_,Option<String>>(4)?}))
        })?;
    let mut st = db.prepare(
        "SELECT batch,CASE WHEN state='sending' AND started<unixepoch()-120 THEN 'retry' ELSE state END,
                message,raw FROM media_class_batches WHERE job=? ORDER BY batch"
    )?;
    let mut batches = st
        .query_map([id], |r| {
            Ok(
                json!({"number":r.get::<_,u32>(0)?, "state":r.get::<_,String>(1)?,
            "message":r.get::<_,String>(2)?, "raw":r.get::<_,Option<String>>(3)?,"items":[]}),
            )
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut st = db.prepare(
        "SELECT batch,path,suggestion,decision FROM media_class_items WHERE job=? ORDER BY path",
    )?;
    let mut rows = st.query([id])?;
    while let Some(row) = rows.next()? {
        let n = row.get::<_, u32>(0)? as usize;
        let items = batches
            .get_mut(n)
            .and_then(|b| b["items"].as_array_mut())
            .ok_or_else(|| Error::internal("invalid batch"))?;
        items.push(json!({"path":row.get::<_,String>(1)?,
            "suggestion":row.get::<_,Option<String>>(2)?, "decision":row.get::<_,Option<String>>(3)?}));
    }
    result["batches"] = json!(batches);
    Ok(result)
}
async fn show(State(s): State<Store>, h: HeaderMap, Path(id): Path<i64>) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction()?;
        owned(&tx, owner(&tx, &key)?, id)?;
        Ok(Json(details(&tx, id)?))
    })
    .await
}
async fn remove(State(s): State<Store>, h: HeaderMap, Path(id): Path<i64>) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        owned(&tx, owner(&tx, &key)?, id)?;
        tx.execute("DELETE FROM media_class_jobs WHERE id=?", [id])?;
        tx.commit()?;
        Ok(Json(json!({"removed":true})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scope {
    kind: String,
    #[serde(default)]
    folder: String,
    #[serde(default)]
    after: String,
}
fn relative(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 4096
        && !path
            .chars()
            .any(|c| c.is_control() || c == '\\' || c == ':')
        && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
}
async fn plan(State(s): State<Store>, h: HeaderMap, Json(q): Json<Scope>) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=owner(&tx,&key)?;
        let config=Config::load(&tx)?;configured(&config,config.revision)?;
        if !matches!(q.kind.as_str(),"videos"|"music"|"audiobooks") || (!q.folder.is_empty() && !relative(&q.folder)) || (!q.after.is_empty() && !relative(&q.after)) {
            return Err(Error::bad("请选择本地影音库并输入相对目录"));
        }
        let mut files=tx.prepare("SELECT f.path,f.item,f.digest,coalesce(c.revision,0) FROM classification_files f LEFT JOIN media_classes c USING(kind,item,digest)
            WHERE f.kind=?1 AND (?2='' OR substr(f.path,1,length(?2)+1)=?2||'/') AND f.path>?3 ORDER BY f.path LIMIT ?4")?
            .query_map(params![q.kind,q.folder,q.after,(WINDOW+1) as i64],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        if files.is_empty(){return Err(Error::bad("此范围没有已扫描的影音原件"))}
        // The index stores relative paths. Never forward an absolute or ambiguous imported path.
        if files.iter().take(WINDOW).any(|f|!relative(&f.0)){return Err(Error::bad("范围内含不支持的路径，请选择具体子目录或整理文件名"))}
        let next=files.get(WINDOW).map(|_| &files[WINDOW-1].0);
        tx.execute("INSERT INTO media_class_jobs(owner,kind,folder,origin,model,config_revision,next_path) VALUES(?,?,?,?,?,?,?)",
            params![uid,q.kind,q.folder,http_url(&config.endpoint)?.origin().ascii_serialization(),config.model,config.revision,next])?;
        let id=tx.last_insert_rowid();
        files.truncate(WINDOW);
        let (mut batch, mut count, mut bytes) = (0, 0, 0);
        // Keep a small directory together. Split oversized directories across bounded calls.
        for group in files.chunk_by(|a,b| a.0.rsplit_once('/').map(|v|v.0)==b.0.rsplit_once('/').map(|v|v.0)) {
            let group_bytes: usize = group.iter().map(|f|f.0.len()).sum();
            if count>0 && (count+group.len()>BATCH || bytes+group_bytes>6000) {
                batch+=1; count=0; bytes=0;
            }
            for (path,item,digest,revision) in group {
                if count==BATCH || bytes+path.len()>6000 {
                    batch+=1; count=0; bytes=0;
                }
                if count==0 {
                    tx.execute("INSERT INTO media_class_batches(job,batch) VALUES(?,?)",params![id,batch])?;
                }
                tx.execute("INSERT INTO media_class_items(job,batch,path,item,digest,prior_revision) VALUES(?,?,?,?,?,?)",
                    params![id,batch,path,item,digest,revision])?;
                count+=1;
                bytes+=path.len();
            }
        }
        let response=details(&tx,id)?;tx.commit()?;Ok(Json(response))
    }).await
}
fn paths(db: &Connection, id: i64, batch: i64, kind: &str) -> Result<Vec<String>> {
    let mut st=db.prepare("SELECT i.path,EXISTS(SELECT 1 FROM classification_files f WHERE f.kind=? AND f.path=i.path AND f.item=i.item AND f.digest=i.digest)
        FROM media_class_items i WHERE job=? AND batch=? ORDER BY i.path")?;
    let mut rows = st.query(params![kind, id, batch])?;
    let mut paths = Vec::new();
    while let Some(row) = rows.next()? {
        if !row.get::<_, bool>(1)? {
            return Err(Error::conflict("本批次的文件索引已变化，请重新预览。"));
        }
        paths.push(row.get(0)?);
    }
    Ok(paths)
}
#[derive(Deserialize)]
struct Suggestion {
    path: String,
    category: String,
}
fn parsed(raw: &str, expected: &[String]) -> Result<HashMap<String, String>> {
    let invalid = || {
        Error(
            StatusCode::BAD_GATEWAY,
            "本批回答没有为每个文件返回唯一有效分类，可重试或重新预览。".into(),
        )
    };
    let json = raw
        .strip_prefix("```json")
        .or_else(|| raw.strip_prefix("```"))
        .and_then(|s| s.trim().strip_suffix("```"))
        .unwrap_or(raw);
    let rows: Vec<Suggestion> = serde_json::from_str(json.trim()).map_err(|_| invalid())?;
    if rows.len() != expected.len() {
        return Err(invalid());
    }
    let mut out = HashMap::new();
    for row in rows {
        if !CATEGORIES.contains(&row.category.as_str())
            || !expected.contains(&row.path)
            || out.insert(row.path, row.category).is_some()
        {
            return Err(invalid());
        }
    }
    Ok(out)
}
async fn send(
    State(s): State<Store>,
    h: HeaderMap,
    Path((id, batch)): Path<(i64, i64)>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let slots = Arc::clone(&s.ai_requests);
    let session_key = key.clone();
    let (config,input,call,permit) = s.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid = owner(&tx, &session_key)?;
        let (kind,revision) = owned(&tx,uid,id)?;
        let config = Config::load(&tx)?;
        configured(&config,revision)?;
        let changed = tx.execute(
            "UPDATE media_class_batches SET state='sending',started=unixepoch(),message=''
             WHERE job=? AND batch=? AND (state IN ('ready','retry') OR (state='sending' AND started<unixepoch()-120))",
            params![id,batch]
        )?;
        if changed != 1 {return Err(Error::conflict("批次已发送或不存在，请刷新任务。"));}
        let input = paths(&tx,id,batch,&kind)?;
        let now = tx.query_row("SELECT unixepoch()",[],|r|r.get(0))?;
        tx.execute("DELETE FROM reading_ai_calls WHERE created_at<?",[now-30*86400])?;
        let (call,permit) = reserve(&tx,uid,&format!("media/{id}/{batch}"),now,&config,slots)?;
        tx.execute("UPDATE media_class_batches SET attempt=? WHERE job=? AND batch=?",params![call,id,batch])?;
        tx.commit()?;
        Ok((config,input,call,permit))
    }).await?;
    let jobs = s.background_jobs.clone();
    jobs.spawn(async move {
        let _permit = permit;
        let instructions = "你是家庭媒体分类器。输入路径含有 S 加数字及 E 加数字时，category 一律填写 series，mp4、mkv 都适用。按此规则先判断剧集。独立电影用 movie、音乐 music、有声书 audiobook、其他 other。只输出 JSON 数组，每项为 path 和 category，原样复制路径。";
        let messages = json!([
            {"role":"system","content":instructions},
            {"role":"user","content":json!({"paths":input}).to_string()}
        ]);
        let answer = generate(&config, &messages, 2048).await.and_then(|raw| {
            Ok((parsed(&raw, &input)?, raw))
        });
        s.work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute("UPDATE reading_ai_calls SET pending=0 WHERE id=?", [call])?;
            let auth = owner(&tx,&key).and_then(|uid| owned(&tx,uid,id)).and_then(|(kind,revision)| {
                configured(&Config::load(&tx)?,revision)?;
                paths(&tx,id,batch,&kind)?;
                Ok(())
            });
            match auth.and(answer) {
                Ok((items,raw)) => {
                    let saved = tx.execute(
                        "UPDATE media_class_batches SET state='done',raw=? WHERE job=? AND batch=? AND attempt=?",
                        params![raw,id,batch,call]
                    )?;
                    if saved != 1 {return Err(Error::conflict("该批次已被替换。"));}
                    for (path,category) in items {
                        tx.execute("UPDATE media_class_items SET suggestion=? WHERE job=? AND path=?",params![category,id,path])?;
                    }
                    tx.commit()?;
                    Ok(Json(json!({"readyForReview":true})))
                }
                Err(error) => {
                    tx.execute("UPDATE media_class_batches SET state='retry',message=? WHERE job=? AND batch=? AND attempt=?",
                        params![error.1,id,batch,call])?;
                    tx.commit()?;
                    Err(error)
                }
            }
        }).await
    }).await.map_err(Error::internal)?
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Review {
    paths: Vec<String>,
    approve: bool,
}
async fn review(
    State(s): State<Store>,
    h: HeaderMap,
    Path(id): Path<i64>,
    Json(q): Json<Review>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (kind,_) = owned(&tx,owner(&tx,&key)?,id)?;
        if q.paths.is_empty() || q.paths.len()>BATCH || q.paths.iter().collect::<HashSet<_>>().len()!=q.paths.len() {
            return Err(Error::bad("请勾选本批次内要处理的文件"));
        }
        for path in q.paths {
            let (item,digest,revision,category) = tx.query_row(
                "SELECT item,digest,prior_revision,suggestion FROM media_class_items
                 WHERE job=? AND path=? AND decision IS NULL AND suggestion IS NOT NULL",
                params![id,path], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,i64>(2)?,r.get::<_,String>(3)?))
            ).optional()?.ok_or_else(|| Error::conflict("文件未取得建议或已经处理，请刷新。"))?;
            if q.approve {
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM classification_files WHERE kind=? AND item=? AND digest=? AND path=?)",
                    params![kind,item,digest,path], |r| r.get(0)
                )?;
                if !exists {return Err(Error::conflict("原件已变化，请重新预览。"));}
                let current = tx.query_row(
                    "SELECT category,revision FROM media_classes WHERE kind=? AND item=? AND digest=?",
                    params![kind,item,digest], |r| Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?))
                ).optional()?;
                if current.as_ref().is_none_or(|(c,_)| *c!=category) {
                    if current.as_ref().map_or(0,|(_,v)|*v)!=revision {
                        return Err(Error::conflict("分类已在其他任务中更改，请重新预览。"));
                    }
                    tx.execute(
                        "INSERT INTO media_classes(kind,item,digest,category,revision) VALUES(?,?,?,?,1)
                         ON CONFLICT(kind,item,digest) DO UPDATE SET category=excluded.category,revision=revision+1",
                        params![kind,item,digest,category]
                    )?;
                }
            }
            let decision = if q.approve {"approved"} else {"skipped"};
            tx.execute("UPDATE media_class_items SET decision=? WHERE job=? AND path=?", params![decision,id,path])?;
        }
        tx.commit()?;
        Ok(Json(json!({"saved":true})))
    }).await
}
