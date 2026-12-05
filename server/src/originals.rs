mod group;
pub mod pairing;
pub(crate) use group::scan_roots;

use crate::{
    auth::{session, token, user},
    db::{Error, Result, Store},
    library::portable_name,
    upload_directory::{Directory, relative},
    video_scan::modified_ns,
};
use axum::{
    Json,
    extract::{Path as ApiPath, Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, io, path::Path};
use tokio::sync::OwnedSemaphorePermit;

const TRASH: &str = ".family-trash";
const INBOX: &str = crate::audio_upload::INBOX;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Books,
    Videos,
    Music,
    Audiobooks,
}
impl Kind {
    fn key(self) -> &'static str {
        match self {
            Self::Books => "books",
            Self::Videos => "videos",
            Self::Music => "music",
            Self::Audiobooks => "audiobooks",
        }
    }
    pub fn audio(self) -> bool {
        matches!(self, Self::Music | Self::Audiobooks)
    }
    pub fn root(self, s: &Store) -> Result<&Path> {
        match self {
            Self::Books => Some(s.books.as_path()),
            Self::Videos => Some(s.videos.as_path()),
            Self::Music => s.music.as_deref(),
            Self::Audiobooks => s.audiobooks.as_deref(),
        }
        .ok_or_else(|| Error::bad("该库尚未配置存储目录"))
    }
    fn lock(self, s: &Store) -> Result<OwnedSemaphorePermit> {
        match self {
            Self::Books => &s.ingest,
            Self::Videos => &s.video_catalog,
            _ => &s.audio_scan,
        }
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::conflict("媒体库正在处理其他文件，请稍后重试"))
    }
    fn catalog(self) -> &'static str {
        match self {
            Self::Books => {
                "SELECT path,book AS item,title,book AS digest FROM shared_locations JOIN books ON book=books.id"
            }
            Self::Videos => {
                "SELECT path,video AS item,title,video AS digest FROM video_files JOIN videos ON video=videos.id"
            }
            Self::Music => {
                "SELECT path,id AS item,title,digest FROM audio_chapters WHERE available AND is_music"
            }
            Self::Audiobooks => {
                "SELECT path,id AS item,title,digest FROM audio_chapters WHERE available AND NOT is_music"
            }
        }
    }
}
pub fn directory(root: &Path, kind: Kind, folder: &str) -> Result<Directory> {
    if kind.audio() && (folder == INBOX || folder.starts_with(".family-inbox/")) {
        Directory::open(
            &root.join(INBOX),
            folder.strip_prefix(".family-inbox/").unwrap_or(""),
        )
    } else {
        Directory::open(root, folder)
    }
}
fn split(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}
fn trash_name(kind: Kind, original: &str, id: &str) -> String {
    let prefix = if kind.audio() && original.starts_with(".family-inbox/") {
        ".family-inbox/"
    } else {
        ""
    };
    format!("{prefix}{TRASH}/{id}")
}
fn unavailable() -> Error {
    Error::conflict("原件位置或内容已变化，请刷新后核对")
}
fn missing() -> Error {
    Error(StatusCode::NOT_FOUND, "此项文件操作已结束或不存在".into())
}

#[derive(Deserialize, Default)]
pub struct Filter {
    #[serde(default)]
    q: String,
    #[serde(default)]
    after: String,
}
pub async fn catalog(
    State(s): State<Store>,
    ApiPath(kind): ApiPath<Kind>,
    h: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let paths = s.clone();
    s.work(move|db|{
        user(db,&key)?.require_admin()?;
        let root=kind.root(&paths)?;
        let sql=format!("SELECT path,item,title FROM ({}) WHERE path>?1 AND (instr(lower(path),lower(?2)) OR instr(lower(title),lower(?2)) OR item=?2 OR ?2='') ORDER BY path LIMIT 51",kind.catalog());
        let mut q=db.prepare(&sql)?;
        let mut rows=Vec::new();
        for row in q.query_map(params![filter.after, filter.q],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))?{
            let (path,id,title)=row?;
            let (parent,name)=split(&path);
            let grouped=kind==Kind::Books && id.starts_with("dir-");
            let reason=if kind==Kind::Books && !grouped && group::member_of(db,&path)?{"此原件属于目录漫画，请从整组入口整理"}
            else if portable_name(name).is_err(){"当前名称不支持跨平台移动"}
            else if let Ok(dir)=directory(root,kind,parent){
                if !fs::symlink_metadata(dir.child(name)).is_ok_and(|m|if grouped {m.is_dir()}else{m.is_file()}){"原件已变化，请重新扫描"}
                else if !writable(&dir){"目录只读"}else{""}
            }else{"目录不可用"};
            let members=if grouped {Some(db.query_row("SELECT pages FROM books WHERE id=?",[&id],|r|r.get::<_,u32>(0))?)}else{None};
            rows.push(json!({"path":path,"id":id,"title":title,"reason":reason,"group":grouped,"memberCount":members}));
        }
        let more=rows.len()>50;rows.truncate(50);
        Ok(Json(json!({"files":rows,"more":more})))
    }).await
}
#[cfg(target_os = "linux")]
fn writable(dir: &Directory) -> bool {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    CString::new(dir.child(".").as_os_str().as_bytes())
        .is_ok_and(|p| unsafe { libc::access(p.as_ptr(), libc::W_OK) == 0 })
}
#[cfg(not(target_os = "linux"))]
fn writable(dir: &Directory) -> bool {
    fs::metadata(dir.child(".")).is_ok_and(|m| !m.permissions().readonly())
}

#[derive(Serialize)]
struct Job {
    id: String,
    kind: Kind,
    item: String,
    #[serde(skip)]
    digest: String,
    original: String,
    source: String,
    target: String,
    operation: String,
    state: String,
}
const COLS: &str = "id,kind,item,digest,original,source,target,operation,state";
const ALL_JOBS: &str = "(SELECT * FROM original_jobs UNION ALL SELECT id,'books',book,book,original,source,target,operation,state FROM comic_group_jobs)";
impl Job {
    fn group(&self) -> bool {
        self.kind == Kind::Books && self.item.starts_with("dir-")
    }
    fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        let kind = match r.get_ref(1)?.as_str()? {
            "books" => Kind::Books,
            "videos" => Kind::Videos,
            "music" => Kind::Music,
            "audiobooks" => Kind::Audiobooks,
            _ => return Err(rusqlite::Error::InvalidQuery),
        };
        Ok(Self {
            id: r.get(0)?,
            kind,
            item: r.get(2)?,
            digest: r.get(3)?,
            original: r.get(4)?,
            source: r.get(5)?,
            target: r.get(6)?,
            operation: r.get(7)?,
            state: r.get(8)?,
        })
    }
    fn get(db: &Connection, id: &str) -> Result<Self> {
        db.query_row(
            &format!("SELECT {COLS} FROM {ALL_JOBS} WHERE id=?"),
            [id],
            Self::row,
        )
        .optional()?
        .ok_or_else(missing)
    }
    fn file(&self, root: &Path, path: &str, create_trash: bool) -> Result<(Directory, String)> {
        let (folder, name) = split(path);
        portable_name(name)?;
        if path == trash_name(self.kind, &self.original, &self.id) {
            let base = if folder.starts_with(".family-inbox/") {
                root.join(INBOX)
            } else {
                root.to_path_buf()
            };
            crate::upload_io::ordinary(&base)?;
            let trash = base.join(TRASH);
            if create_trash {
                crate::upload_io::make_dir(&trash)?;
            }
            crate::upload_io::ordinary(&trash)?;
            Ok((Directory::open(&trash, "")?, name.to_owned()))
        } else {
            Ok((directory(root, self.kind, folder)?, name.to_owned()))
        }
    }
}
pub async fn jobs(
    State(s): State<Store>,
    ApiPath(kind): ApiPath<Kind>,
    h: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move|db|{
        user(db,&key)?.require_admin()?;
        let sql=format!("SELECT {COLS} FROM {ALL_JOBS} WHERE kind=? AND id>? AND (instr(lower(original),lower(?3)) OR item=?3 OR ?3='') ORDER BY id LIMIT 51");
        let mut q=db.prepare(&sql)?;
        let mut list=q.query_map(params![kind.key(),filter.after,filter.q],Job::row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        let more=list.len()>50;
        list.truncate(50);
        Ok(Json(json!({"items":list,"more":more})))
    }).await
}

#[derive(Deserialize)]
pub struct Start {
    name: Option<String>,
    path: String,
    id: String,
    operation: String,
    directory: Option<String>,
}
pub async fn start(
    State(s): State<Store>,
    ApiPath(kind): ApiPath<Kind>,
    h: HeaderMap,
    Json(input): Json<Start>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let paths = s.clone();
    s.work(move |db| start_file(db, &paths, &key, kind, input))
        .await
}
fn start_file(
    db: &mut Connection,
    paths: &Store,
    key: &str,
    kind: Kind,
    input: Start,
) -> Result<Json<Value>> {
    user(db, key)?.require_admin()?;
    let _guard = kind.lock(paths)?;
    start_locked(db, paths, key, kind, input, None)
}

pub(crate) fn archive_book(
    db: &mut Connection,
    paths: &Store,
    key: &str,
    path: String,
    id: String,
    receipt: &str,
) -> Result<Json<Value>> {
    start_locked(
        db,
        paths,
        key,
        Kind::Books,
        Start {
            name: None,
            path,
            id,
            operation: "trash".into(),
            directory: None,
        },
        Some(receipt),
    )
}

fn start_locked(
    db: &mut Connection,
    paths: &Store,
    key: &str,
    kind: Kind,
    input: Start,
    receipt: Option<&str>,
) -> Result<Json<Value>> {
    let root = kind.root(paths)?;
    let (folder, name) = split(&input.path);
    portable_name(name)?;
    let dir = directory(root, kind, folder)?;
    if !writable(&dir) {
        return Err(Error::conflict("原件目录只读"));
    }
    let sql = format!(
        "SELECT digest FROM ({}) WHERE path=? AND item=?",
        kind.catalog()
    );
    let digest: String = db
        .query_row(&sql, params![input.path, input.id], |r| r.get(0))
        .optional()?
        .ok_or_else(unavailable)?;
    let grouped = kind == Kind::Books && input.id.starts_with("dir-") && receipt.is_none();
    if kind == Kind::Books {
        group::check_pending(db, &input.path)?;
        if !grouped && group::member_of(db, &input.path)? {
            return Err(Error::conflict("请从所属目录漫画的整组入口整理"));
        }
    }
    if !grouped && digest.len() != 64 {
        return Err(Error::bad("请选择单个书籍或影音原件"));
    }
    let id = token();
    let rename = input.operation == "rename";
    let dst = match input.operation.as_str() {
        "rename" => {
            let new_name = input
                .name
                .as_deref()
                .ok_or_else(|| Error::bad("请填写新名称"))?;
            portable_name(new_name)?;
            if !grouped {
                pairing::same_extension(name, new_name)?;
            }
            relative(folder, new_name)
        }
        "move" => relative(
            input
                .directory
                .as_deref()
                .ok_or_else(|| Error::bad("请选择目标目录"))?,
            name,
        ),
        "trash" => trash_name(kind, &input.path, &id),
        _ => return Err(Error::bad("未知的原件操作")),
    };
    if dst == input.path {
        return Err(Error::bad("新旧位置相同"));
    }
    let job = Job {
        id,
        kind,
        item: input.id,
        digest,
        source: input.path.clone(),
        original: input.path,
        target: dst,
        operation: if rename {
            "move".into()
        } else {
            input.operation
        },
        state: "pending".into(),
    };
    if kind == Kind::Books {
        group::check_pending(db, &job.target)?;
    }
    if grouped {
        return group::start(db, root, key, &job);
    }
    if !fs::symlink_metadata(dir.child(name_for(&job.source))).is_ok_and(|m| m.is_file()) {
        return Err(unavailable());
    }
    let (target, leaf) = job.file(root, &job.target, job.operation == "trash")?;
    if !writable(&target) || !target.free(&leaf)? {
        return Err(Error::conflict("目标目录只读或已有同名原件"));
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    user(&tx, key)?.require_admin()?;
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM original_jobs WHERE kind=? AND source=? AND state='pending')",
        params![kind.key(), job.source],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(Error::conflict("原件有待处理的操作，请在管理页继续"));
    }
    tx.execute(
        "INSERT INTO original_jobs VALUES(?,?,?,?,?,?,?,?,?)",
        params![
            job.id,
            kind.key(),
            job.item,
            job.digest,
            job.original,
            job.source,
            job.target,
            job.operation,
            job.state
        ],
    )?;
    if let Some(receipt) = receipt {
        crate::book_replacements::bind_archive(&tx, receipt, &job.item, &job.id)?;
    }
    tx.commit()?;
    execute(db, root, Some(key), &job)
}
fn name_for(path: &str) -> &str {
    split(path).1
}

#[derive(Deserialize)]
pub struct Command {
    operation: String,
    directory: Option<String>,
}
pub async fn act(
    State(s): State<Store>,
    ApiPath(id): ApiPath<String>,
    h: HeaderMap,
    Json(cmd): Json<Command>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let paths = s.clone();
    s.work(move |db| handle_job(db, &paths, &key, id, cmd))
        .await
}
fn handle_job(
    db: &mut Connection,
    paths: &Store,
    key: &str,
    id: String,
    cmd: Command,
) -> Result<Json<Value>> {
    user(db, key)?.require_admin()?;
    let kind = Job::get(db, &id)?.kind;
    let _guard = kind.lock(paths)?;
    let mut job = Job::get(db, &id)?;
    let root = kind.root(paths)?;
    if job.group() {
        return group::act(db, root, key, job, cmd);
    }
    if job.state == "trashed" && matches!(cmd.operation.as_str(), "restore" | "purge") {
        let target = if cmd.operation == "purge" {
            String::new()
        } else if let Some(folder) = cmd.directory {
            relative(&folder, name_for(&job.original))
        } else {
            job.original.clone()
        };
        if !target.is_empty() {
            if kind == Kind::Books {
                group::check_pending(db, &target)?;
            }
            let (dir, name) = job.file(root, &target, false)?;
            if !writable(&dir) || !dir.free(&name)? {
                return Err(Error::conflict("恢复目录只读或已有同名文件，请另选位置"));
            }
        }
        job.source = trash_name(kind, &job.original, &id);
        job.target = target;
        job.operation = cmd.operation;
        job.state = "pending".into();
        db.execute(
            "UPDATE original_jobs SET source=?,target=?,operation=?,state='pending' WHERE id=?",
            params![job.source, job.target, job.operation, id],
        )?;
    } else if job.state == "pending" && cmd.operation == "cancel" {
        let (dir, name) = job.file(root, &job.source, false)?;
        if !fs::symlink_metadata(dir.child(&name)).is_ok_and(|m| m.is_file()) {
            return Err(Error::conflict("原件已移动，请继续完成入库"));
        }
        if !job.target.is_empty() {
            let (to, leaf) = job.file(root, &job.target, false)?;
            #[cfg(target_os = "linux")]
            if linked_pair(&dir.child(&name), &to.child(&leaf)) {
                return Err(Error::conflict("目标已经连到原件，请继续完成操作"));
            }
            if !to.free(&leaf)? && checked_file(&dir.child(&name), &job.digest).is_err() {
                return Err(Error::conflict("源和目标都已变化，请先核对实际文件"));
            }
        }
        if matches!(job.operation.as_str(), "purge" | "restore") {
            db.execute("UPDATE original_jobs SET state='trashed',operation='trash',source=original,target=? WHERE id=?",params![trash_name(kind,&job.original,&id),id])?;
        } else {
            db.execute("DELETE FROM original_jobs WHERE id=?", [id])?;
        }
        return Ok(Json(json!({"cancelled":true})));
    } else if job.state != "pending" || cmd.operation != "retry" {
        return Err(Error::conflict("操作状态已变化，请刷新"));
    }
    execute(db, root, Some(key), &job)
}
fn read_hash(path: &Path) -> Result<(fs::Metadata, String)> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut file = options.open(path).map_err(|_| unavailable())?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(unavailable());
    }
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash)?;
    if !same(&meta, &fs::symlink_metadata(path)?)? {
        return Err(unavailable());
    }
    Ok((meta, hex::encode(hash.finalize())))
}
fn checked_file(path: &Path, digest: &str) -> Result<fs::Metadata> {
    let (meta, actual) = read_hash(path)?;
    if actual != digest {
        return Err(unavailable());
    }
    Ok(meta)
}
fn same(a: &fs::Metadata, b: &fs::Metadata) -> Result<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if a.dev() != b.dev() || a.ino() != b.ino() {
            return Ok(false);
        }
    }
    Ok(b.is_file() && a.len() == b.len() && modified_ns(a)? == modified_ns(b)?)
}
#[cfg(target_os = "linux")]
fn linked_pair(from: &Path, to: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let (Ok(a), Ok(b)) = (fs::symlink_metadata(from), fs::symlink_metadata(to)) else {
        return false;
    };
    a.is_file() && b.is_file() && a.ino() != 0 && a.ino() == b.ino() && a.dev() == b.dev()
}

#[cfg(target_os = "linux")]
fn move_file(from: &Path, to: &Path) -> Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let cpath = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(Error::internal);
    let (source, dest) = (cpath(from)?, cpath(to)?);
    // Keep both parents pinned and use a non-replacing rename on supporting mounts.
    if unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            source.as_ptr(),
            libc::AT_FDCWD,
            dest.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    } == 0
    {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    match error.raw_os_error() {
        Some(libc::EXDEV) => {
            return Err(Error::conflict(
                "目标位于另一个挂载卷，请选择同一卷内的目录",
            ));
        }
        Some(libc::EEXIST) if linked_pair(from, to) => return Ok(fs::remove_file(from)?),
        Some(libc::EEXIST) => return Err(Error::conflict("目标已有同名原件")),
        Some(libc::EINVAL | libc::ENOSYS | libc::EOPNOTSUPP) => (),
        _ => return Err(error.into()),
    }
    // Docker Desktop bind mounts can reject RENAME_NOREPLACE. A hard link makes
    // the complete file visible at the destination before removing the old name.
    // A retry may see both names after a crash; only the identical inode qualifies.
    match fs::hard_link(from, to) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists && linked_pair(from, to) => (),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            return Err(Error::conflict("目标已有同名原件"));
        }
        Err(e)
            if matches!(
                e.raw_os_error(),
                Some(libc::EXDEV | libc::EOPNOTSUPP | libc::EPERM)
            ) =>
        {
            return Err(Error::conflict(
                "该挂载不支持此跨目录移动，请选择同一可写卷",
            ));
        }
        Err(e) => return Err(e.into()),
    }
    if !linked_pair(from, to) {
        return Err(Error::conflict("未能核对两处文件身份，原件已保留"));
    }
    fs::remove_file(from)?;
    Ok(())
}
#[cfg(not(target_os = "linux"))]
fn move_file(from: &Path, to: &Path) -> Result<()> {
    let mut file = tempfile::TempPath::try_from_path(from)?;
    file.disable_cleanup(true);
    file.persist_noclobber(to).map_err(|e| e.error.into())
}
fn execute(db: &mut Connection, root: &Path, key: Option<&str>, j: &Job) -> Result<Json<Value>> {
    if j.group() {
        return group::execute(db, root, key, j);
    }
    let (parent, name) = j.file(root, &j.source, false)?;
    let src = parent.child(&name);
    let target = if j.operation == "purge" {
        None
    } else {
        Some(j.file(root, &j.target, false)?)
    };
    let dst = target.as_ref().map(|(d, n)| d.child(n));
    let pending = !crate::upload_io::absent(&src)?;
    if key.is_none() && pending {
        return Ok(Json(json!({"pending":true})));
    }
    let check = if pending {
        Some(checked_file(&src, &j.digest)?)
    } else {
        dst.as_ref()
            .map(|p| checked_file(p, &j.digest))
            .transpose()?
    };
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some(key) = key {
        user(&tx, key)?.require_admin()?;
    }
    if pending {
        if !same(
            check.as_ref().ok_or_else(unavailable)?,
            &fs::symlink_metadata(&src)?,
        )? {
            return Err(unavailable());
        }
        if let Some(dst) = &dst {
            move_file(&src, dst)?;
        } else {
            fs::remove_file(&src)?;
        }
    }
    if let Some(dst) = dst
        && !same(
            check.as_ref().ok_or_else(unavailable)?,
            &fs::symlink_metadata(dst)?,
        )?
    {
        return Err(unavailable());
    }
    if j.operation != "purge" {
        update_location(
            &tx,
            j.kind,
            &j.item,
            &j.original,
            &j.source,
            (j.operation != "trash").then_some(j.target.as_str()),
            check.as_ref().ok_or_else(unavailable)?,
        )?;
    }
    if j.operation == "trash" {
        tx.execute(
            "UPDATE original_jobs SET state='trashed' WHERE id=?",
            [&j.id],
        )?;
    } else {
        tx.execute("DELETE FROM original_jobs WHERE id=?", [&j.id])?;
    }
    tx.commit()?;
    Ok(Json(json!({"id":j.id,"operation":j.operation})))
}
fn update_location(
    db: &Connection,
    kind: Kind,
    item: &str,
    original: &str,
    source: &str,
    target: Option<&str>,
    meta: &fs::Metadata,
) -> Result<()> {
    match kind {
        Kind::Books => {
            db.execute(
                "DELETE FROM locations WHERE path=? AND book=?",
                params![source, item],
            )?;
            if let Some(target) = target {
                db.execute("INSERT INTO locations(path,book) VALUES(?,?) ON CONFLICT(path) DO UPDATE SET book=excluded.book",params![target,item])?;
            }
        }
        Kind::Videos => {
            db.execute("INSERT OR IGNORE INTO original_sidecars SELECT * FROM video_subtitle_files WHERE video=?",[item])?;
            db.execute(
                "DELETE FROM video_files WHERE path=? AND video=?",
                params![source, item],
            )?;
            if let Some(target) = target {
                db.execute("INSERT INTO video_files(path,video,mtime_ns) VALUES(?,?,?) ON CONFLICT(path) DO UPDATE SET video=excluded.video,mtime_ns=excluded.mtime_ns",params![target,item,modified_ns(meta)?])?;
            }
        }
        Kind::Music | Kind::Audiobooks => {
            db.execute(
                "INSERT OR IGNORE INTO audio_managed_paths(chapter,logical) VALUES(?,?)",
                params![item, original],
            )?;
            db.execute(
                "UPDATE audio_chapters SET path=?,available=?,mtime_ns=? WHERE id=?",
                params![
                    target.unwrap_or(original),
                    target.is_some(),
                    modified_ns(meta)?,
                    item
                ],
            )?;
            if kind == Kind::Music {
                db.execute(
                    "UPDATE music_lists SET revision=revision+1 WHERE id='queue'",
                    [],
                )?;
            }
        }
    }
    Ok(())
}

// Only reconcile a filesystem change that was already performed. A restart must
// not initiate a pending move or erase an original just because an intent exists.
pub fn recover(db: &mut Connection, s: &Store) -> Result<()> {
    let jobs = {
        let mut q = db.prepare(&format!(
            "SELECT {COLS} FROM {ALL_JOBS} WHERE state='pending'"
        ))?;
        q.query_map([], Job::row)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    for job in jobs {
        if let Err(e) = job
            .kind
            .root(s)
            .and_then(|root| execute(db, root, None, &job))
        {
            eprintln!("原件操作待管理员核对 {}: {}", job.id, e.1);
        }
    }
    Ok(())
}
