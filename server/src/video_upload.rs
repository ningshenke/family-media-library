use crate::{
    auth::{session, token, user},
    db::{Error, Result, Store},
    library::portable_name,
    upload_directory::{self, Directory},
    video_scan::{catalog_permit, inspect, mime, modified_ns},
};
use axum::{
    Json,
    extract::{Path as ApiPath, Query, Request, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

use crate::upload_io::{CHUNK, absent, make_dir, ordinary, read_chunk, write_chunk};
const COLUMNS: &str = "id,name,size,sha256,received,state,directory";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Upload {
    id: String,
    name: String,
    directory: Option<String>,
    size: i64,
    sha256: String,
    received: i64,
    state: String,
    chunk_size: usize,
}
impl Upload {
    fn row(r: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            name: r.get(1)?,
            size: r.get(2)?,
            sha256: r.get(3)?,
            received: r.get(4)?,
            state: r.get(5)?,
            directory: r.get(6)?,
            chunk_size: CHUNK,
        })
    }
    fn staged(&self, root: &Path) -> PathBuf {
        root.join(".reader-uploads").join(&self.id)
    }
    fn relative(&self) -> String {
        match &self.directory {
            Some(dir) => upload_directory::relative(dir, &self.name),
            None => format!("上传/{}/{}", self.name, self.name),
        }
    }
}
fn admin(db: &Connection, key: &str) -> Result<i64> {
    let who = user(db, key)?;
    who.require_admin()?;
    Ok(who.id)
}
fn lookup(db: &Connection, uid: i64, id: &str) -> Result<Upload> {
    db.query_row(
        &format!("SELECT {COLUMNS} FROM video_uploads WHERE owner=? AND id=?"),
        params![uid, id],
        Upload::row,
    )
    .optional()?
    .ok_or_else(|| Error(StatusCode::NOT_FOUND, "未找到当前账号的上传任务".into()))
}
fn target_free(root: &Path, name: &str, directory: Option<&Directory>) -> Result<()> {
    let taken = match directory {
        Some(dir) => !dir.free(name)?,
        None => !absent(&root.join(name))? || !absent(&root.join("上传").join(name))?,
    };
    if taken {
        return Err(Error::conflict("同名视频已存在，请改名后上传"));
    }
    Ok(())
}
#[derive(Deserialize)]
pub struct Create {
    name: String,
    directory: Option<String>,
    size: i64,
    sha256: String,
}

pub async fn start(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<Create>,
) -> Result<Json<Upload>> {
    let key = session(&headers)?;
    let root = store.videos.clone();
    store.work(move |db| {
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=admin(&tx,&key)?;
        portable_name(&input.name)?;
        let directory=input.directory.as_deref().map(|d|Directory::open(&root,d)).transpose()?;
        if mime(Path::new(&input.name)).is_none() { return Err(Error::bad("请选择 MP4、M4V、MOV、WebM 或 MKV 视频")); }
        if !(12..=9_007_199_254_740_991).contains(&input.size) || input.sha256.len()!=64 ||
            !input.sha256.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) {
            return Err(Error::bad("视频长度或 SHA-256 无效"));
        }
        if let Some(task)=tx.query_row(
            &format!("SELECT {COLUMNS} FROM video_uploads
              WHERE owner=? AND directory IS ? AND name=? AND sha256=? AND size=? ORDER BY rowid DESC LIMIT 1"),
            params![uid,input.directory,input.name,input.sha256,input.size], Upload::row
        ).optional()? {
            if task.state!="complete" {return Ok(Json(task));}
            // A repeated request after a lost completion response can use the last receipt.
            let relative=task.relative();
            let file=root.join(&relative);
            let stamp:Option<i64>=tx.query_row("SELECT mtime_ns FROM video_files WHERE path=? AND video=?",
                params![relative,task.sha256], |r|r.get(0)).optional()?;
            if let (Some(stamp), Ok(meta)) = (stamp, fs::metadata(&file))
                && file.canonicalize()? == file && meta.is_file()
                && meta.len() == task.size as u64 && modified_ns(&meta)? == stamp {
                return Ok(Json(task));
            }
        }
        target_free(&root,&input.name,directory.as_ref())?;
        let reserved:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM video_uploads WHERE directory IS ? COLLATE NOCASE AND name=? COLLATE NOCASE AND state!='complete')",
            params![input.directory,input.name], |r|r.get(0))?;
        if reserved { return Err(Error::conflict("此文件名已有未完成的上传，请选择原文件续传或改名")); }
        let id=token();
        tx.execute("INSERT INTO video_uploads(id,owner,name,size,sha256,directory) VALUES(?,?,?,?,?,?)",
            params![id,uid,input.name,input.size,input.sha256,input.directory])?;
        let task=lookup(&tx,uid,&id)?;
        tx.commit()?;
        Ok(Json(task))
    }).await
}
pub async fn list(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Vec<Upload>>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let uid = admin(db, &key)?;
        let sql = format!("SELECT {COLUMNS} FROM video_uploads WHERE owner=? AND state!='complete' ORDER BY rowid");
        let mut q = db.prepare(&sql)?;
        Ok(Json(q.query_map([uid],Upload::row)?.collect::<rusqlite::Result<Vec<_>>>()?))
    }).await
}
pub async fn get(
    State(store): State<Store>,
    ApiPath(id): ApiPath<String>,
    headers: HeaderMap,
) -> Result<Json<Upload>> {
    let key = session(&headers)?;
    store
        .work(move |db| Ok(Json(lookup(db, admin(db, &key)?, &id)?)))
        .await
}

#[derive(Deserialize)]
pub struct Offset {
    offset: i64,
}
pub async fn append(
    State(store): State<Store>,
    ApiPath(id): ApiPath<String>,
    Query(at): Query<Offset>,
    request: Request,
) -> Result<Json<Upload>> {
    let key = session(request.headers())?;
    let check = key.clone();
    let job = id.clone();
    store
        .work(move |db| {
            lookup(db, admin(db, &check)?, &job)?;
            Ok(())
        })
        .await?;
    let permit = store
        .upload_chunks
        .clone()
        .try_acquire_owned()
        .map_err(|_| {
            Error(
                StatusCode::TOO_MANY_REQUESTS,
                "视频分片正在传输，请重试".into(),
            )
        })?;
    let bytes = read_chunk(request).await?;
    let root = store.videos.clone();
    store
        .work(move |db| {
            let _permit = permit;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = admin(&tx, &key)?;
            let mut task = lookup(&tx, uid, &id)?;
            if task.state != "open" || at.offset != task.received {
                return Err(Error::conflict("上传位置已变化，请重新读取任务"));
            }
            let end = task.received + bytes.len() as i64;
            if end > task.size {
                return Err(Error::bad("分片超出声明的文件长度"));
            }
            write_chunk(&root, &task.id, &task.name, task.received, &bytes)?;
            tx.execute(
                "UPDATE video_uploads SET received=? WHERE id=?",
                params![end, id],
            )?;
            tx.commit()?;
            task.received = end;
            Ok(Json(task))
        })
        .await
}

fn publish(db: &mut Connection, root: &Path, key: &str, id: &str) -> Result<Upload> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let uid = admin(&tx, key)?;
    let mut task = lookup(&tx, uid, id)?;
    if task.state == "complete" {
        return Ok(task);
    }
    if task.received != task.size {
        return Err(Error::conflict("请先上传剩余分片"));
    }
    let staging = task.staged(root);
    let relative = task.relative();
    let final_file = root.join(&relative);
    let parent = final_file.parent().expect("managed video path");
    let directory = task
        .directory
        .as_deref()
        .map(|d| Directory::open(root, d))
        .transpose()?;
    if directory.is_none() {
        make_dir(&root.join("上传"))?;
    }
    let pending = if directory.is_some() {
        staging.join(&task.name)
    } else {
        staging.clone()
    };
    let recovering = task.state == "publishing" && absent(&pending)?;
    let source = if recovering {
        ordinary(parent)?;
        final_file.clone()
    } else {
        target_free(root, &task.name, directory.as_ref())?;
        ordinary(&staging)?;
        staging.join(&task.name)
    };
    ordinary(&source)?;
    tx.execute(
        "UPDATE video_uploads SET state='publishing' WHERE id=?",
        [id],
    )?;
    tx.commit()?;

    // Hash outside the write transaction so large files do not block reading progress.
    let format = mime(Path::new(&task.name)).ok_or_else(|| Error::bad("未知的视频格式"))?;
    let scanned = inspect(root, &source, &relative, format, |_| Ok(()))?;
    if scanned.id != task.sha256 || source.metadata()?.len() != task.size as u64 {
        return Err(Error::conflict(
            "完整文件校验失败，请丢弃未完成任务并重新上传原文件",
        ));
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    admin(&tx, key)?;
    if !recovering {
        target_free(root, &task.name, directory.as_ref())?;
        if let Some(dir) = &directory {
            dir.publish(&source, &task.name)?;
        } else {
            fs::rename(&staging, parent)?;
        }
    }
    if directory.is_some() {
        if !absent(&staging)? {
            ordinary(&staging)?;
            fs::remove_dir(&staging)?;
        }
        ordinary(&final_file)?;
    }
    let known:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM videos WHERE id=?1) AND NOT EXISTS(SELECT 1 FROM video_first_recognition WHERE video=?1)",[&scanned.id],|r|r.get(0))?;
    scanned.index(&tx)?;
    if !known {
        let rules = crate::video_rules::read(&tx)?;
        let folder = Path::new(&scanned.path).parent().unwrap_or(Path::new(""));
        let rule = crate::video_rules::policy(&rules, folder);
        if !rule
            .as_ref()
            .is_some_and(|p| p.mode == crate::video_rules::Mode::Ignore)
        {
            crate::video_recognition::recognize(
                root,
                &scanned,
                &mut Default::default(),
                rule.as_ref(),
            )?
            .index(&tx, &scanned.id, true)?;
            tx.execute(
                "DELETE FROM video_first_recognition WHERE video=?",
                [&scanned.id],
            )?;
        }
    }
    tx.execute("UPDATE video_uploads SET state='complete' WHERE id=?", [id])?;
    tx.commit()?;
    task.state = "complete".into();
    Ok(task)
}

pub async fn finish(
    State(store): State<Store>,
    ApiPath(id): ApiPath<String>,
    headers: HeaderMap,
) -> Result<Json<Upload>> {
    let key = session(&headers)?;
    let permit = catalog_permit(&store)?;
    let root = store.videos.clone();
    store
        .work(move |db| {
            let _permit = permit;
            Ok(Json(publish(db, &root, &key, &id)?))
        })
        .await
}

pub async fn cancel(
    State(store): State<Store>,
    ApiPath(id): ApiPath<String>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    let permit = catalog_permit(&store)?;
    let root = store.videos.clone();
    store
        .work(move |db| {
            let _permit = permit;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let task = lookup(&tx, admin(&tx, &key)?, &id)?;
            if task.state == "complete" {
                return Err(Error::conflict("该上传已完成"));
            }
            let staging = task.staged(&root);
            let staged_file = staging.join(&task.name);
            if task.state == "publishing"
                && absent(&staged_file)?
                && !absent(&root.join(task.relative()))?
            {
                return Err(Error::conflict("原文件已发布，请继续完成入库"));
            }
            if !absent(&staging)? {
                ordinary(&staging)?;
                let file = staging.join(&task.name);
                if !absent(&file)? {
                    ordinary(&file)?;
                    fs::remove_file(file)?;
                }
                fs::remove_dir(staging)?;
            }
            tx.execute("DELETE FROM video_uploads WHERE id=?", [id])?;
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
