use crate::{
    audiobook_scan::mime,
    auth::{session, token, user},
    db::{Error, Result, Store},
    library::portable_name,
    upload_io::{CHUNK, absent, make_dir, ordinary, read_chunk, write_chunk},
    video_scan::{inspect, modified_ns},
};
use axum::{
    Json,
    extract::{Path as Id, Query, Request, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const INBOX: &str = ".family-inbox";
const FIELDS: &str = "id,music,folder,name,size,sha256,received,state";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    id: String,
    music: bool,
    folder: String,
    name: String,
    size: i64,
    sha256: String,
    received: i64,
    state: String,
    chunk_size: usize,
}
impl Task {
    fn row(r: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            music: r.get(1)?,
            folder: r.get(2)?,
            name: r.get(3)?,
            size: r.get(4)?,
            sha256: r.get(5)?,
            received: r.get(6)?,
            state: r.get(7)?,
            chunk_size: CHUNK,
        })
    }
    fn relative(&self) -> String {
        format!("{INBOX}/{}/{}", self.folder, self.name)
    }
    fn stage(&self) -> PathBuf {
        PathBuf::from(INBOX)
            .join(".reader-uploads")
            .join(&self.id)
            .join(&self.name)
    }
}
fn library(store: &Store, music: bool) -> Result<&Path> {
    (if music {
        &store.music
    } else {
        &store.audiobooks
    })
    .as_deref()
    .ok_or_else(|| Error::bad("请先配置音频存储目录"))
}
fn admin(db: &Connection, key: &str) -> Result<i64> {
    let who = user(db, key)?;
    who.require_admin()?;
    Ok(who.id)
}
fn lookup(db: &Connection, key: &str, id: &str) -> Result<Task> {
    let uid = admin(db, key)?;
    db.query_row(
        &format!("SELECT {FIELDS} FROM audio_uploads WHERE id=? AND owner=?"),
        params![id, uid],
        Task::row,
    )
    .optional()?
    .ok_or_else(|| Error(StatusCode::NOT_FOUND, "未找到此账号的音频上传".into()))
}
#[derive(Deserialize)]
pub struct Create {
    music: bool,
    folder: String,
    name: String,
    size: i64,
    sha256: String,
}
pub async fn start(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(req): Json<Create>,
) -> Result<Json<Task>> {
    let key = session(&headers)?;
    let cfg = store.clone();
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=admin(&tx,&key)?;
        portable_name(&req.folder)?;portable_name(&req.name)?;
        if mime(Path::new(&req.name)).is_none(){return Err(Error::bad("请选择 MP3、M4A、M4B、WAV、FLAC、Ogg 或 Opus 音频"))}
        if !(12..=9_007_199_254_740_991).contains(&req.size) || req.sha256.len()!=64 || !req.sha256.bytes().all(|b|b.is_ascii_digit() || (b'a'..=b'f').contains(&b)){
            return Err(Error::bad("音频长度或校验值无效"))
        }
        let root=library(&cfg,req.music)?;
        let inbox=root.join(INBOX);
        make_dir(&inbox).map_err(|_|Error::bad("请检查音频上传目录的挂载与写权限"))?;
        let prior=tx.query_row(&format!("SELECT {FIELDS} FROM audio_uploads WHERE owner=? AND music=? AND folder=? AND name=? AND size=? AND sha256=? ORDER BY rowid DESC LIMIT 1"),
            params![uid,req.music,req.folder,req.name,req.size,req.sha256],Task::row).optional()?;
        if let Some(task)=prior{
            if task.state!="complete"{return Ok(Json(task))}
            let rel=task.relative();
            let file=root.join(&rel);
            let stamp=tx.query_row("SELECT mtime_ns FROM audio_chapters WHERE is_music=? AND path=? AND digest=? AND available=1",params![task.music,rel,task.sha256],|r|r.get::<_,i64>(0)).optional()?;
            if let (Some(stamp),Ok(meta))=(stamp,fs::metadata(&file)) && meta.len()==task.size as u64 && modified_ns(&meta)?==stamp && file.canonicalize()?==file{return Ok(Json(task))}
        }
        if !absent(&root.join(&req.folder).join(&req.name))? || !absent(&inbox.join(&req.folder).join(&req.name))?{
            return Err(Error::conflict("此目录已有同名文件，请更改文件名或目标目录"))
        }
        if tx.query_row("SELECT EXISTS(SELECT 1 FROM audio_uploads WHERE music=? AND folder=? COLLATE NOCASE AND name=? COLLATE NOCASE AND state!='complete')",
            params![req.music,req.folder,req.name],|r|r.get::<_,bool>(0))?{return Err(Error::conflict("此目标已被上传任务占用，请选择原文件续传或改名"))}
        let id=token();
        tx.execute("INSERT INTO audio_uploads(id,owner,music,folder,name,size,sha256) VALUES(?,?,?,?,?,?,?)",params![id,uid,req.music,req.folder,req.name,req.size,req.sha256])?;
        let task=lookup(&tx,&key,&id)?;tx.commit()?;Ok(Json(task))
    }).await
}
pub async fn list(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Vec<Task>>> {
    let key = session(&headers)?;
    store.work(move|db|{
        let uid=admin(db,&key)?;
        let mut q=db.prepare(&format!("SELECT {FIELDS} FROM audio_uploads WHERE owner=? AND state!='complete' ORDER BY rowid"))?;
        Ok(Json(q.query_map([uid],Task::row)?.collect::<rusqlite::Result<_>>()?))
    }).await
}
#[derive(Deserialize)]
pub struct Offset {
    offset: i64,
}
pub async fn append(
    State(store): State<Store>,
    Id(id): Id<String>,
    Query(at): Query<Offset>,
    req: Request,
) -> Result<Json<Task>> {
    let key = session(req.headers())?;
    let check = key.clone();
    let job = id.clone();
    store.work(move |db| lookup(db, &check, &job)).await?;
    let permit = store
        .upload_chunks
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error(StatusCode::TOO_MANY_REQUESTS, "分片传输繁忙，请重试".into()))?;
    let bytes = read_chunk(req).await?;
    let cfg = store.clone();
    store
        .work(move |db| {
            let _permit = permit;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let mut task = lookup(&tx, &key, &id)?;
            if task.state != "open" || task.received != at.offset {
                return Err(Error::conflict("上传进度已变化，请重新选择原文件续传"));
            }
            let end = task.received + bytes.len() as i64;
            if end > task.size {
                return Err(Error::bad("分片超出声明的文件长度"));
            }
            let inbox = library(&cfg, task.music)?.join(INBOX);
            ordinary(&inbox)?;
            write_chunk(&inbox, &id, &task.name, task.received, &bytes)?;
            tx.execute(
                "UPDATE audio_uploads SET received=? WHERE id=?",
                params![end, id],
            )?;
            tx.commit()?;
            task.received = end;
            Ok(Json(task))
        })
        .await
}
pub async fn finish(
    State(store): State<Store>,
    Id(id): Id<String>,
    headers: HeaderMap,
) -> Result<Json<Task>> {
    let key = session(&headers)?;
    let cfg = store.clone();
    store
        .work(move |db| {
            let _gate = cfg
                .audio_scan
                .try_acquire()
                .map_err(|_| Error::conflict("音频库正在整理，请稍后完成上传"))?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let mut task = lookup(&tx, &key, &id)?;
            if task.state == "complete" || task.state == "published" {
                return Ok(Json(task));
            }
            if task.received != task.size {
                return Err(Error::conflict("请先上传剩余分片"));
            }
            let root = library(&cfg, task.music)?;
            let stage = task.stage();
            let staged = root.join(&stage);
            let dest = root.join(task.relative());
            let recovering = task.state == "publishing" && absent(&staged)?;
            let relative = if recovering {
                PathBuf::from(task.relative())
            } else {
                stage
            };
            ordinary(&root.join(&relative))?;
            if !recovering && !absent(&dest)? {
                return Err(Error::conflict("目标已存在，请核对原文件"));
            }
            tx.execute(
                "UPDATE audio_uploads SET state='publishing' WHERE id=?",
                [&id],
            )?;
            tx.commit()?;
            let kind = mime(Path::new(&task.name)).ok_or_else(|| Error::bad("音频格式无法识别"))?;
            let rel = relative
                .to_str()
                .ok_or_else(|| Error::bad("音频路径编码错误"))?;
            let scanned = inspect(root, &root.join(&relative), rel, kind, |_| Ok(()))?;
            if scanned.id != task.sha256 || scanned.size != task.size {
                return Err(Error::conflict("音频校验失败，请丢弃暂存后重传"));
            }
            // The audio parser inspects actual audio frames before making the original visible.
            crate::music::read_tags(db, root, &scanned)?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            admin(&tx, &key)?;
            if !recovering {
                ordinary(&root.join(INBOX))?;
                make_dir(dest.parent().unwrap())?;
                ordinary(&staged)?;
                let mut file = tempfile::TempPath::try_from_path(&staged)?;
                file.disable_cleanup(true);
                file.persist_noclobber(&dest).map_err(|e| {
                    if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                        Error::conflict("同名文件已存在")
                    } else {
                        e.error.into()
                    }
                })?;
            }
            let staging_parent = staged.parent().unwrap();
            if !absent(staging_parent)? {
                ordinary(staging_parent)?;
                fs::remove_dir(staging_parent)?;
            }
            tx.execute(
                "UPDATE audio_uploads SET state='published' WHERE id=?",
                [id],
            )?;
            tx.commit()?;
            task.state = "published".into();
            Ok(Json(task))
        })
        .await
}
pub async fn cancel(
    State(store): State<Store>,
    Id(id): Id<String>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    let cfg = store.clone();
    store
        .work(move |db| {
            let _gate = cfg
                .audio_scan
                .try_acquire()
                .map_err(|_| Error::conflict("音频库正在整理，请稍后重试"))?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let task = lookup(&tx, &key, &id)?;
            let root = library(&cfg, task.music)?;
            let file = root.join(task.stage());
            if task.state == "complete"
                || task.state == "published"
                || (task.state == "publishing"
                    && absent(&file)?
                    && !absent(&root.join(task.relative()))?)
            {
                return Err(Error::conflict("原件已保存，请完成扫描入库"));
            }
            if !absent(&file)? {
                ordinary(&file)?;
                fs::remove_file(&file)?;
            }
            let dir = file.parent().unwrap();
            if !absent(dir)? {
                ordinary(dir)?;
                fs::remove_dir(dir)?;
            }
            tx.execute("DELETE FROM audio_uploads WHERE id=?", [id])?;
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
