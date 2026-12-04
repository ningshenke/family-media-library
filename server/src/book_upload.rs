use crate::{
    auth::{self, session, token, user},
    db::{Error, Result, Store},
    format, library,
    upload_directory::{self, Directory},
    upload_io::{CHUNK, absent, make_dir, ordinary, read_chunk, write_chunk},
};
use axum::{
    Json,
    extract::{Path as ApiPath, Query, Request, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub member_upload: bool,
}
fn current(db: &Connection) -> Result<Settings> {
    Ok(Settings {
        member_upload: db.query_row(
            "SELECT member_upload FROM book_upload_settings WHERE singleton=1",
            [],
            |r| r.get(0),
        )?,
    })
}
pub(crate) fn uploader(db: &Connection, key: &str) -> Result<auth::User> {
    let who = user(db, key)?;
    if !who.admin && !current(db)?.member_upload {
        return Err(Error(
            StatusCode::FORBIDDEN,
            "管理员已关闭成员上传书籍。".into(),
        ));
    }
    Ok(who)
}
pub async fn settings(State(s): State<Store>, h: HeaderMap) -> Result<Json<Settings>> {
    let key = session(&h)?;
    s.work(move |db| {
        user(db, &key)?;
        Ok(Json(current(db)?))
    })
    .await
}
pub async fn configure(
    State(s): State<Store>,
    h: HeaderMap,
    Json(input): Json<Settings>,
) -> Result<Json<Settings>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        user(&tx, &key)?.require_admin()?;
        tx.execute(
            "UPDATE book_upload_settings SET member_upload=? WHERE singleton=1",
            [input.member_upload],
        )?;
        tx.commit()?;
        Ok(Json(input))
    })
    .await
}
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Conflict {
    #[default]
    Rename,
    Skip,
    Fail,
}
impl Conflict {
    fn name(self) -> &'static str {
        match self {
            Self::Rename => "rename",
            Self::Skip => "skip",
            Self::Fail => "fail",
        }
    }
}
pub(crate) fn folder(name: &str) -> String {
    let p = Path::new(name);
    let kind = match format::format(name) {
        Some("kindle") => p
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("kindle"),
        Some(other) => other,
        None => unreachable!("validated book name"),
    };
    format!(
        "{}（{}）",
        p.file_stem().unwrap_or_default().to_string_lossy(),
        kind.to_ascii_uppercase()
    )
}
fn numbered(original: &str, i: usize) -> Result<String> {
    if i == 1 {
        return Ok(original.to_owned());
    }
    let path = Path::new(original);
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let suffix = format!(" ({i}).{extension}");
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(original);
    let mut end = stem.len().min(220 - suffix.len());
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    let name = format!("{}{suffix}", &stem[..end]);
    library::portable_name(&name)?;
    Ok(name)
}
fn occupied(
    db: &Connection,
    root: &Path,
    name: &str,
    except: &str,
    directory: Option<&str>,
) -> Result<bool> {
    let parent = folder(name);
    let taken = match directory {
        Some(path) => !Directory::open(root, path)?.free(name)?,
        None => !absent(&root.join(name))? || !absent(&root.join("上传").join(&parent))?,
    };
    if taken {
        return Ok(true);
    }
    Ok(db.query_row("SELECT EXISTS(SELECT 1 FROM book_uploads WHERE directory IS ? COLLATE NOCASE AND folder=? COLLATE NOCASE AND id<>? AND state IN('open','publishing'))",params![directory,parent,except],|r|r.get(0))?)
}
pub(crate) fn destination(
    db: &Connection,
    root: &Path,
    original: &str,
    policy: Conflict,
    except: &str,
    directory: Option<&str>,
) -> Result<Option<String>> {
    for i in 1..=10000 {
        let name = numbered(original, i)?;
        if !occupied(db, root, &name, except, directory)? {
            return Ok(Some(name));
        }
        match policy {
            Conflict::Skip => return Ok(None),
            Conflict::Fail => {
                return Err(Error(
                    StatusCode::CONFLICT,
                    format!("「{name}」已存在或正在上传"),
                ));
            }
            Conflict::Rename => {}
        }
    }
    Err(Error::conflict("同名书籍过多，请更改原文件名"))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Create {
    name: String,
    size: i64,
    sha256: String,
    request_id: String,
    directory: Option<String>,
    #[serde(default)]
    on_conflict: Conflict,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    id: String,
    name: String,
    target_name: String,
    directory: Option<String>,
    size: i64,
    sha256: String,
    received: i64,
    state: String,
    on_conflict: String,
    chunk_size: usize,
}
impl Task {
    fn row(r: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            name: r.get(1)?,
            target_name: r.get(2)?,
            size: r.get(3)?,
            sha256: r.get(4)?,
            received: r.get(5)?,
            state: r.get(6)?,
            on_conflict: r.get(7)?,
            chunk_size: CHUNK,
            directory: r.get(8)?,
        })
    }
    fn staged(&self, root: &Path) -> PathBuf {
        root.join(".reader-uploads").join(&self.id)
    }
    fn pending_path(&self, root: &Path) -> PathBuf {
        let stage = self.staged(root);
        if self.directory.is_some() {
            stage.join(&self.name)
        } else {
            stage
        }
    }
    fn relative(&self) -> String {
        match &self.directory {
            Some(dir) => upload_directory::relative(dir, &self.target_name),
            None => format!("上传/{}/{}", folder(&self.target_name), self.target_name),
        }
    }
}
const SELECT: &str =
    "SELECT id,name,target_name,size,sha256,received,state,policy,directory FROM book_uploads";
fn lookup(db: &Connection, uid: i64, id: &str) -> Result<Task> {
    db.query_row(
        &format!("{SELECT} WHERE owner=? AND id=?"),
        params![uid, id],
        Task::row,
    )
    .optional()?
    .ok_or_else(|| Error(StatusCode::NOT_FOUND, "未找到本账号的书籍上传任务".into()))
}
fn declare(
    db: &Connection,
    root: &Path,
    uid: i64,
    input: &Create,
    batch_tasks: &HashSet<String>,
) -> Result<Task> {
    library::portable_name(&input.name)?;
    if let Some(dir) = &input.directory {
        Directory::open(root, dir)?;
    }
    if format::format(&input.name).is_none() {
        return Err(Error::bad("请选择支持的书籍格式"));
    }
    if !(1..=format::file_limit(&input.name) as i64).contains(&input.size) {
        return Err(Error::bad(format!(
            "「{}」为空或超过该格式的大小上限",
            input.name
        )));
    }
    if input.sha256.len() != 64
        || !input
            .sha256
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return Err(Error::bad("原文件摘要无效"));
    }
    if !(16..=64).contains(&input.request_id.len())
        || !input
            .request_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err(Error::bad("上传请求标识无效"));
    }
    if let Some(task) = db
        .query_row(
            &format!("{SELECT} WHERE id=(SELECT task FROM book_upload_requests WHERE owner=? AND request_id=?)"),
            params![uid, input.request_id],
            Task::row,
        )
        .optional()?
    {
        if task.directory != input.directory || task.name != input.name
            || task.sha256 != input.sha256
            || task.size != input.size
        {
            return Err(Error::conflict("该上传请求已绑定到其他文件"));
        }
        return Ok(task);
    }
    let mut pending=db.prepare(&format!("{SELECT} WHERE owner=? AND directory IS ? AND name=? AND size=? AND sha256=? AND state IN('open','publishing') ORDER BY rowid"))?;
    for task in pending.query_map(
        params![uid, input.directory, input.name, input.size, input.sha256],
        Task::row,
    )? {
        let task = task?;
        if !batch_tasks.contains(&task.id) {
            bind_request(db, uid, &input.request_id, &task.id)?;
            return Ok(task);
        }
    }
    let name = destination(
        db,
        root,
        &input.name,
        input.on_conflict,
        "",
        input.directory.as_deref(),
    )?;
    let state = if name.is_some() { "open" } else { "skipped" };
    let name = name.as_ref().unwrap_or(&input.name);
    let id = token();
    db.execute("INSERT INTO book_uploads(id,owner,name,target_name,folder,policy,size,sha256,state,directory) VALUES(?,?,?,?,?,?,?,?,?,?)",
        params![id,uid,input.name,name,folder(name),input.on_conflict.name(),input.size,input.sha256,state,input.directory])?;
    bind_request(db, uid, &input.request_id, &id)?;
    lookup(db, uid, &id)
}
fn bind_request(db: &Connection, uid: i64, request: &str, id: &str) -> Result<()> {
    db.execute(
        "INSERT INTO book_upload_requests VALUES(?,?,?)",
        params![uid, request, id],
    )?;
    Ok(())
}
async fn reserve(s: Store, key: String, files: Vec<Create>) -> Result<Vec<Task>> {
    if files.is_empty() || files.len() > 20 {
        return Err(Error::bad("每批可选 1 至 20 个文件"));
    }
    let root = s.books.clone();
    s.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid = uploader(&tx, &key)?.id;
        let mut fail_names = HashSet::new();
        let mut reserved = HashSet::new();
        let mut tasks = Vec::with_capacity(files.len());
        for file in files {
            if file.on_conflict == Conflict::Fail
                && !fail_names.insert((
                    file.directory.as_ref().map(|s| s.to_lowercase()),
                    file.name.to_lowercase(),
                ))
            {
                return Err(Error::conflict("批次包含重名文件"));
            }
            let task = declare(&tx, &root, uid, &file, &reserved)?;
            if !reserved.insert(task.id.clone()) {
                return Err(Error::bad("批次包含重复的请求标识"));
            }
            tasks.push(task);
        }
        tx.commit()?;
        Ok(tasks)
    })
    .await
}
pub async fn start(
    State(s): State<Store>,
    h: HeaderMap,
    Json(input): Json<Create>,
) -> Result<Json<Task>> {
    Ok(Json(reserve(s, session(&h)?, vec![input]).await?.remove(0)))
}
pub async fn batch(
    State(s): State<Store>,
    h: HeaderMap,
    Json(inputs): Json<Vec<Create>>,
) -> Result<Json<Vec<Task>>> {
    Ok(Json(reserve(s, session(&h)?, inputs).await?))
}
pub async fn list(State(s): State<Store>, h: HeaderMap) -> Result<Json<Vec<Task>>> {
    let key = session(&h)?;
    s.work(move |db| {
        let uid = user(db, &key)?.id;
        let mut q = db.prepare(&format!(
            "{SELECT} WHERE owner=? AND state IN('open','publishing') ORDER BY rowid"
        ))?;
        Ok(Json(
            q.query_map([uid], Task::row)?
                .collect::<rusqlite::Result<Vec<_>>>()?,
        ))
    })
    .await
}
pub async fn get(
    State(s): State<Store>,
    ApiPath(id): ApiPath<String>,
    h: HeaderMap,
) -> Result<Json<Task>> {
    let key = session(&h)?;
    s.work(move |db| Ok(Json(lookup(db, user(db, &key)?.id, &id)?)))
        .await
}
#[derive(Deserialize)]
pub struct Offset {
    offset: i64,
}
pub async fn append(
    State(s): State<Store>,
    ApiPath(id): ApiPath<String>,
    Query(at): Query<Offset>,
    req: Request,
) -> Result<Json<Task>> {
    let key = session(req.headers())?;
    let check = key.clone();
    let job = id.clone();
    s.work(move |db| {
        lookup(db, uploader(db, &check)?.id, &job)?;
        Ok(())
    })
    .await?;
    let permit = s
        .upload_chunks
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error(StatusCode::TOO_MANY_REQUESTS, "上传分片繁忙，请重试".into()))?;
    let bytes = read_chunk(req).await?;
    let root = s.books.clone();
    s.work(move |db| {
        let _permit = permit;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut task = lookup(&tx, uploader(&tx, &key)?.id, &id)?;
        if task.state != "open" || task.received != at.offset {
            return Err(Error::conflict("上传位置已变化，请重新读取任务"));
        }
        let end = task.received + bytes.len() as i64;
        if end > task.size {
            return Err(Error::bad("分片超出声明的文件长度"));
        }
        write_chunk(&root, &id, &task.name, task.received, &bytes)?;
        tx.execute(
            "UPDATE book_uploads SET received=? WHERE id=?",
            params![end, id],
        )?;
        tx.commit()?;
        task.received = end;
        Ok(Json(task))
    })
    .await
}

fn discard_staged(task: &Task, root: &Path) -> Result<()> {
    let dir = task.staged(root);
    if !absent(&dir)? {
        ordinary(&dir)?;
        for name in [&task.name, &task.target_name] {
            let path = dir.join(name);
            if !absent(&path)? {
                ordinary(&path)?;
                fs::remove_file(path)?
            }
        }
        fs::remove_dir(dir)?;
    }
    Ok(())
}
fn finish_file(db: &mut Connection, root: &Path, key: &str, id: &str) -> Result<Task> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let uid = uploader(&tx, key)?.id;
    let mut task = lookup(&tx, uid, id)?;
    if matches!(task.state.as_str(), "complete" | "skipped") {
        return Ok(task);
    }
    if task.received != task.size {
        return Err(Error::conflict("请先传完剩余分片"));
    }
    let directory = task
        .directory
        .as_deref()
        .map(|d| Directory::open(root, d))
        .transpose()?;
    if directory.is_none() {
        make_dir(&root.join("上传"))?;
    }
    if task.state == "open" {
        if occupied(&tx, root, &task.target_name, id, task.directory.as_deref())? {
            let policy = match task.on_conflict.as_str() {
                "rename" => Conflict::Rename,
                "skip" => Conflict::Skip,
                _ => Conflict::Fail,
            };
            let Some(name) =
                destination(&tx, root, &task.name, policy, id, task.directory.as_deref())?
            else {
                discard_staged(&task, root)?;
                tx.execute("UPDATE book_uploads SET state='skipped' WHERE id=?", [id])?;
                tx.commit()?;
                task.state = "skipped".into();
                return Ok(task);
            };
            task.target_name = name;
        }
        tx.execute(
            "UPDATE book_uploads SET state='publishing',target_name=?,folder=? WHERE id=?",
            params![task.target_name, folder(&task.target_name), id],
        )?;
    }
    tx.commit()?;
    let staging = task.staged(root);
    let final_file = root.join(task.relative());
    let target = final_file.parent().expect("managed book folder");
    let published = absent(&task.pending_path(root))?;
    let source = if published {
        final_file.clone()
    } else {
        ordinary(&staging)?;
        let old = staging.join(&task.name);
        if absent(&old)? {
            staging.join(&task.target_name)
        } else {
            old
        }
    };
    ordinary(&source)?;
    let book = verify(db, root, &source, &task)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    uploader(&tx, key)?;
    if let Some(dir) = directory {
        if !published {
            dir.publish(&source, &task.target_name)?;
        }
        if !absent(&staging)? {
            ordinary(&staging)?;
            fs::remove_dir(&staging)?;
        }
        ordinary(&final_file)?;
    } else if !published {
        if !absent(target)? || !absent(&root.join(&task.target_name))? {
            return Err(Error::conflict("目标已被其他文件占用，原文件已保留"));
        }
        let named = staging.join(&task.target_name);
        if named != source {
            if !absent(&named)? {
                return Err(Error::conflict("暂存文件名已被占用"));
            }
            fs::rename(&source, named)?;
        }
        fs::rename(staging, target)?;
    }
    library::index(&tx, &task.sha256, &task.relative(), book)?;
    tx.execute("UPDATE book_uploads SET state='complete' WHERE id=?", [id])?;
    tx.commit()?;
    task.state = "complete".into();
    Ok(task)
}
pub async fn finish(
    State(s): State<Store>,
    ApiPath(id): ApiPath<String>,
    h: HeaderMap,
) -> Result<Json<Task>> {
    let key = session(&h)?;
    let root = s.books.clone();
    let gate = s.ingest.clone();
    s.work(move |db| {
        let _permit = gate.try_acquire().map_err(|_| library::ingest_busy())?;
        Ok(Json(finish_file(db, &root, &key, &id)?))
    })
    .await
}
pub async fn cancel(
    State(s): State<Store>,
    ApiPath(id): ApiPath<String>,
    h: HeaderMap,
) -> Result<StatusCode> {
    let key = session(&h)?;
    let root = s.books.clone();
    let gate = s.ingest.clone();
    s.work(move |db| {
        let _permit = gate.try_acquire().map_err(|_| library::ingest_busy())?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let task = lookup(&tx, user(&tx, &key)?.id, &id)?;
        if task.state == "complete"
            || (task.state == "publishing"
                && absent(&task.pending_path(&root))?
                && !absent(&root.join(task.relative()))?)
        {
            return Err(Error::conflict("原文件已发布，请继续完成入库"));
        }
        discard_staged(&task, &root)?;
        tx.execute("DELETE FROM book_uploads WHERE id=?", [id])?;
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

fn verify(
    db: &Connection,
    root: &Path,
    source: &Path,
    task: &Task,
) -> Result<Option<format::Book>> {
    let (sha, book) = library::parse_file(db, root, source, &task.target_name)?;
    if sha != task.sha256 || source.metadata()?.len() != task.size as u64 {
        return Err(Error::conflict("整书校验不符，请丢弃暂存后重新选择原文件"));
    }
    Ok(book)
}

// A stopped process may have published the directory just before committing
// the index. Only finish files whose bytes match the recorded owner-authorized publication.
pub fn recover(db: &mut Connection, root: &Path) -> Result<()> {
    let mut q = db.prepare(&format!("{SELECT} WHERE state='publishing'"))?;
    let tasks = q
        .query_map([], Task::row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(q);
    for task in tasks {
        let path = root.join(task.relative());
        let result = (|| -> Result<()> {
            let stage = task.staged(root);
            if let Some(dir) = &task.directory {
                Directory::open(root, dir)?;
            }
            if !absent(&task.pending_path(root))? || absent(&path)? {
                return Ok(());
            }
            ordinary(&path)?;
            let book = verify(db, root, &path, &task)?;
            if task.directory.is_some() && !absent(&stage)? {
                ordinary(&stage)?;
                fs::remove_dir(&stage)?;
            }
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            library::index(&tx, &task.sha256, &task.relative(), book)?;
            tx.execute(
                "UPDATE book_uploads SET state='complete' WHERE id=? AND state='publishing'",
                [&task.id],
            )?;
            tx.commit()?;
            Ok(())
        })();
        if let Err(error) = result {
            eprintln!("Reader RS: 无法恢复已发布书籍 {}: {}", task.id, error.1);
        }
    }
    Ok(())
}
