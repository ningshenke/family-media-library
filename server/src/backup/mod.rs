use crate::{
    auth::{session, token, user},
    db::{Error, Result, Store},
};
use axum::{
    Json, Router,
    extract::{Path as Id, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    future::Future,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio::sync::watch;
mod archive;
mod command;
mod dav;
pub use command::cli;

#[derive(Clone)]
struct Job {
    status: Arc<Mutex<String>>,
    cancel: watch::Sender<bool>,
}
impl Job {
    fn new() -> Self {
        Self {
            status: Arc::new(Mutex::new("准备中".into())),
            cancel: watch::channel(false).0,
        }
    }
    fn check(&self) -> Result<()> {
        if *self.cancel.borrow() {
            return Err(Error::conflict("备份任务已取消"));
        }
        Ok(())
    }
    fn phase(&self, s: &str) {
        if let Ok(mut p) = self.status.lock() {
            *p = s.into()
        }
    }
    async fn interrupt<T>(&self, work: impl Future<Output = T>) -> Result<T> {
        self.check()?;
        let mut rx = self.cancel.subscribe();
        tokio::select! {result=work=>Ok(result),_=rx.wait_for(|v|*v)=>Err(Error::conflict("备份任务已取消"))}
    }
}
#[derive(Serialize, Deserialize, Clone)]
struct Local {
    id: String,
    name: String,
    created: i64,
    #[serde(flatten)]
    info: archive::Info,
}
struct Record {
    id: String,
    job: Job,
    outcome: Option<std::result::Result<Value, String>>,
}
pub(crate) struct Manager {
    root: PathBuf,
    settings: PathBuf,
    active: Mutex<Option<Record>>,
    config_lock: Mutex<()>,
}
impl Manager {
    pub fn new(data: &Path) -> Self {
        Self {
            root: std::env::var_os("BACKUP_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| data.join("backups")),
            settings: data.join("webdav-connection.json"),
            active: Mutex::default(),
            config_lock: Mutex::new(()),
        }
    }
    fn directory(&self) -> Result<PathBuf> {
        fs::create_dir_all(&self.root)?;
        Ok(self.root.canonicalize()?)
    }
    fn config(&self) -> Result<Option<dav::Config>> {
        match fs::read(&self.settings) {
            Ok(v) => Ok(Some(
                serde_json::from_slice(&v).map_err(|_| Error::bad("WebDAV 本机配置无法读取"))?,
            )),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    fn required(&self) -> Result<dav::Config> {
        self.config()?
            .ok_or_else(|| Error::bad("请先配置 WebDAV 备份目录"))
    }
    fn save(&self, input: Settings) -> Result<()> {
        let _guard = self.config_lock.lock().map_err(Error::internal)?;
        let previous = self.config()?;
        let password = match input.password {
            Some(p) => p,
            None => previous
                .as_ref()
                .filter(|p| {
                    p.url.trim_end_matches('/') == input.url.trim().trim_end_matches('/')
                        && p.username == input.username
                })
                .map(|p| p.password.clone())
                .ok_or_else(|| Error::bad("更换 WebDAV 目录或账号时需要重新填写密码"))?,
        };
        let mut settings = dav::Config {
            url: input.url,
            username: input.username,
            password,
            limit_mib: input.limit_mib,
        };
        settings.validate()?;
        let mut f = tempfile::NamedTempFile::new_in(self.settings.parent().unwrap())?;
        serde_json::to_writer(&mut f, &settings).map_err(Error::internal)?;
        f.flush()?;
        f.as_file().sync_all()?;
        f.persist(&self.settings)
            .map_err(|e| Error::from(e.error))?;
        Ok(())
    }
}
pub fn routes() -> Router<Store> {
    Router::new()
        .route("/api/v1/admin/backups", get(list).post(start))
        .route("/api/v1/admin/backups/webdav", get(settings).put(configure))
        .route("/api/v1/admin/backups/job", get(status))
        .route("/api/v1/admin/backups/job/{id}/cancel", post(cancel))
}
async fn admin(s: &Store, h: &HeaderMap) -> Result<()> {
    let key = session(h)?;
    s.work(move |db| user(db, &key)?.require_admin()).await
}
#[derive(Deserialize)]
struct Settings {
    url: String,
    username: String,
    password: Option<String>,
    #[serde(rename = "limitMiB")]
    limit_mib: u64,
}
async fn settings(State(s): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    admin(&s, &h).await?;
    let data = s.backups.config()?;
    Ok(Json(match data {
        Some(c) => {
            json!({"url":c.url,"username":c.username,"limitMiB":c.limit_mib,"hasPassword":true})
        }
        None => json!({"url":"","username":"","limitMiB":2048,"hasPassword":false}),
    }))
}
async fn configure(
    State(s): State<Store>,
    h: HeaderMap,
    Json(d): Json<Settings>,
) -> Result<StatusCode> {
    admin(&s, &h).await?;
    s.backups.save(d)?;
    Ok(StatusCode::NO_CONTENT)
}
fn local(dir: &Path) -> Result<Local> {
    let meta = dir.join("receipt.json");
    crate::upload_io::ordinary(&meta)?;
    serde_json::from_reader(fs::File::open(meta)?)
        .map_err(|_| Error::bad("备份记录损坏，请核对备份目录"))
}
async fn list(State(s): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    admin(&s, &h).await?;
    let root = s.backups.directory()?;
    let entries = tokio::task::spawn_blocking(move || -> Result<Vec<Local>> {
        let mut rows = Vec::new();
        for entry in fs::read_dir(&root)? {
            let e = entry?;
            let name = e.file_name();
            let Some(id) = name.to_str() else { continue };
            if id.len() == 32
                && id.bytes().all(|b| b.is_ascii_hexdigit())
                && e.file_type()?.is_dir()
            {
                let dir = archive::input_dir(&root, id)?;
                let row = local(&dir)?;
                if row.id == id {
                    rows.push(row)
                }
            }
        }
        rows.sort_by(|a, b| b.created.cmp(&a.created).then_with(|| a.id.cmp(&b.id)));
        Ok(rows)
    })
    .await
    .map_err(Error::internal)??;
    Ok(Json(json!(entries)))
}
#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "lowercase", deny_unknown_fields)]
enum Task {
    Create,
    Upload { local: String, name: String },
    Fetch { name: String, sha256: String },
}
async fn start(
    State(s): State<Store>,
    h: HeaderMap,
    Json(task): Json<Task>,
) -> Result<(StatusCode, Json<Value>)> {
    admin(&s, &h).await?;
    let cfg = match &task {
        Task::Create => s.backups.config()?,
        Task::Upload { name, .. } | Task::Fetch { name, .. } => {
            dav::name(name)?;
            Some(s.backups.required()?)
        }
    };
    let job = Job::new();
    let id = token()[..32].to_string();
    {
        let mut active = s.backups.active.lock().map_err(Error::internal)?;
        if active.as_ref().is_some_and(|r| r.outcome.is_none()) {
            return Err(Error::conflict("已有备份任务正在执行"));
        }
        *active = Some(Record {
            id: id.clone(),
            job: job.clone(),
            outcome: None,
        });
    }
    let manager = s.backups.clone();
    let jobs = s.background_jobs.clone();
    jobs.spawn(async move {
        let outcome = tokio::spawn(execute(s, task, cfg, job))
            .await
            .map_err(Error::internal)
            .and_then(|r| r)
            .map_err(|e| e.1);
        if let Ok(mut tracker) = manager.active.lock()
            && let Some(record) = tracker.as_mut()
        {
            record.outcome = Some(outcome)
        }
    });
    Ok((StatusCode::ACCEPTED, Json(json!({"id":id}))))
}
async fn status(State(s): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    admin(&s, &h).await?;
    let active = s.backups.active.lock().map_err(Error::internal)?;
    let Some(r) = active.as_ref() else {
        return Ok(Json(Value::Null));
    };
    let phase = r.job.status.lock().map_err(Error::internal)?.clone();
    Ok(Json(match &r.outcome {
        None => json!({"id":r.id,"state":"running","phase":phase}),
        Some(Ok(v)) => json!({"id":r.id,"state":"complete","result":v}),
        Some(Err(e)) => json!({"id":r.id,"state":"failed","message":e}),
    }))
}
async fn cancel(State(s): State<Store>, Id(id): Id<String>, h: HeaderMap) -> Result<StatusCode> {
    admin(&s, &h).await?;
    let active = s.backups.active.lock().map_err(Error::internal)?;
    let Some(r) = active
        .as_ref()
        .filter(|r| r.id == id && r.outcome.is_none())
    else {
        return Err(Error::conflict("任务已结束或已变更"));
    };
    r.job.cancel.send_replace(true);
    Ok(StatusCode::NO_CONTENT)
}
async fn execute(s: Store, task: Task, config: Option<dav::Config>, job: Job) -> Result<Value> {
    let root = s.backups.directory()?;
    let scratch = archive::workspace(&root)?;
    let limit = config
        .as_ref()
        .map_or(archive::DEFAULT_LIMIT, dav::Config::limit);
    let archive_path = scratch.path().join("reader-rs.zip");
    let display = match task {
        Task::Create => {
            job.phase("正在创建 SQLite 快照和收集私人原件");
            let database = scratch.path().join("snapshot.sqlite3");
            let path = archive_path.clone();
            let books = s.books.clone();
            let work = job.clone();
            s.work(move |db| {
                archive::snapshot(db, &database, limit, &work)?;
                archive::pack(&database, &books, &path, limit, &work)?;
                fs::remove_file(database)?;
                Ok(())
            })
            .await?;
            None
        }
        Task::Fetch { name, sha256 } => {
            job.phase("正在下载指定的远端备份");
            dav::Dav::from_config(config)?
                .download(&name, &archive_path, &sha256, &job)
                .await?;
            Some(name)
        }
        Task::Upload { local: id, name } => {
            let dir = archive::input_dir(&root, &id)?;
            let row = local(&dir)?;
            if row.id != id {
                return Err(Error::bad("本地备份标识不一致"));
            }
            job.phase("正在核对本地备份");
            let path = archive_path.clone();
            let work = job.clone();
            let expected = row.info.sha256.clone();
            let stage = scratch.path().to_owned();
            let info = tokio::task::spawn_blocking(move || {
                let original = dir.join("reader-rs.zip");
                if fs::metadata(&original)?.len() > limit {
                    return Err(Error::bad("备份超过 WebDAV 上限"));
                }
                archive::copy_package(&original, &path, limit, &work)?;
                archive::verify(&path, &stage, false, limit, Some(&expected), &work)
            })
            .await
            .map_err(Error::internal)??;
            dav::Dav::from_config(config)?
                .upload(&name, &archive_path, info.bytes, &info.sha256, &job)
                .await?;
            return Ok(json!({"name":name,"bytes":info.bytes,"sha256":info.sha256}));
        }
    };
    job.phase("正在核验备份包");
    let check = archive::workspace(scratch.path())?;
    tokio::task::spawn_blocking(move || {
        let info = archive::verify(&archive_path, check.path(), false, limit, None, &job)?;
        drop(check);
        job.check()?;
        let id = token()[..32].to_string();
        let created = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;
        let row = Local {
            id: id.clone(),
            name: display.unwrap_or_else(|| format!("reader-{created}-{}.zip", &id[..8])),
            created,
            info,
        };
        let mut f = archive::private_file(&scratch.path().join("receipt.json"))?;
        serde_json::to_writer(&mut f, &row).map_err(Error::internal)?;
        f.sync_all()?;
        drop(f);
        fs::rename(scratch.path(), root.join(id))?;
        Ok(json!(row))
    })
    .await
    .map_err(Error::internal)?
}
impl dav::Dav {
    fn from_config(config: Option<dav::Config>) -> Result<Self> {
        Self::new(config.ok_or_else(|| Error::bad("请先设置 WebDAV"))?)
    }
}
