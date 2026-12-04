use super::Job;
use crate::db::{Error, Result};
use rusqlite::{
    Connection, OpenFlags,
    backup::{Backup, StepResult},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

const DB: &str = "data/reader.sqlite3";
const MAX_FILES: usize = 60_000;
pub const DEFAULT_LIMIT: u64 = 2 * 1024 * 1024 * 1024;
pub const MAX_LIMIT: u64 = 4095 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
pub struct Manifest {
    format: String,
    schema: i64,
    database_sha256: String,
    acquired: usize,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Info {
    pub bytes: u64,
    pub sha256: String,
    pub schema: i64,
    pub acquired: usize,
}
fn bad_zip(_: zip::result::ZipError) -> Error {
    Error::bad("备份 ZIP 无法读取或写入，请检查文件和空间")
}
pub fn workspace(parent: &Path) -> io::Result<tempfile::TempDir> {
    let mut builder = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    builder.prefix(".reader-backup-").tempdir_in(parent)
}
pub fn private_file(path: &Path) -> io::Result<File> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}
fn private_dir(path: &Path) -> io::Result<()> {
    let mut opts = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        opts.mode(0o700);
    }
    opts.recursive(false).create(path)
}
pub fn copy_package(from: &Path, to: &Path, limit: u64, job: &Job) -> Result<()> {
    let mut out = private_file(to)?;
    copy(File::open(from)?, &mut out, limit, job)?;
    out.sync_all()?;
    Ok(())
}
fn limit_error() -> Error {
    Error::bad("备份超过容量上限")
}
pub fn hex_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())
}
fn copy<R: Read, W: Write>(
    mut input: R,
    mut out: W,
    limit: u64,
    job: &Job,
) -> Result<(u64, String)> {
    let mut sha = Sha256::new();
    let mut n = 0;
    let mut chunk = vec![0; 128 * 1024];
    loop {
        job.check()?;
        let len = input.read(&mut chunk)?;
        if len == 0 {
            break;
        }
        n += len as u64;
        if n > limit {
            return Err(limit_error());
        }
        out.write_all(&chunk[..len])?;
        sha.update(&chunk[..len])
    }
    Ok((n, hex::encode(sha.finalize())))
}
pub fn digest(path: &Path, limit: u64, job: &Job) -> Result<(u64, String)> {
    copy(File::open(path)?, io::sink(), limit, job)
}
fn inspect(path: &Path) -> Result<(i64, BTreeMap<String, String>)> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
    let ok: String = db.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    if ok != "ok" || db.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err(Error::bad("快照未通过 SQLite 完整性或外键校验"));
    }
    for name in ["users", "books", "locations", "shelf", "progress"] {
        if !db
            .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")?
            .exists([name])?
        {
            return Err(Error::bad("快照缺少 Reader RS 业务表"));
        }
    }
    let schema = db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?;
    let mut paths = BTreeMap::new();
    let mut query =
        db.prepare("SELECT path,book FROM locations WHERE path GLOB '.reader-acquired/*'")?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        let name: String = r.get(0)?;
        let hash: String = r.get(1)?;
        let suffix = name
            .strip_prefix(&format!(".reader-acquired/{hash}/original."))
            .unwrap_or("");
        if !hex_hash(&hash)
            || !matches!(
                suffix,
                "txt" | "epub" | "pdf" | "mobi" | "azw3" | "cbz" | "zip"
            )
        {
            return Err(Error::bad("快照包含无法识别的私人原件路径"));
        }
        paths.insert(name, hash);
        if paths.len() > MAX_FILES - 2 {
            return Err(Error::bad("备份文件数量超限"));
        }
    }
    Ok((schema, paths))
}
pub fn snapshot(db: &Connection, dest: &Path, limit: u64, job: &Job) -> Result<()> {
    let size:i64=db.query_row("SELECT (SELECT page_size FROM pragma_page_size)*(SELECT page_count FROM pragma_page_count)",[],|r|r.get(0))?;
    if size < 0 || size as u64 > limit {
        return Err(limit_error());
    }
    drop(private_file(dest)?);
    let mut output = Connection::open(dest)?;
    let backup = Backup::new(db, &mut output)?;
    let until = Instant::now() + Duration::from_secs(600);
    loop {
        job.check()?;
        if Instant::now() >= until {
            return Err(Error::conflict("数据库持续忙碌，未能取得一致快照"));
        }
        match backup.step(256)? {
            StepResult::Done => break,
            StepResult::Busy | StepResult::Locked => std::thread::sleep(Duration::from_millis(40)),
            _ => std::thread::yield_now(),
        }
    }
    Ok(())
}
pub fn pack(database: &Path, books: &Path, out: &Path, limit: u64, job: &Job) -> Result<()> {
    let (schema, files) = inspect(database)?;
    let mut zip = ZipWriter::new(private_file(out)?);
    let opts = SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)
        .unix_permissions(0o600);
    zip.start_file(DB, opts).map_err(bad_zip)?;
    let (mut total, database_sha256) = copy(File::open(database)?, &mut zip, limit, job)?;
    for (name, expected) in &files {
        job.check()?;
        let source = books.join(name);
        let real = source
            .canonicalize()
            .map_err(|_| Error::bad("备份引用的私人原件已缺失，请核对书籍卷"))?;
        if !real.starts_with(books) || !real.is_file() {
            return Err(Error::bad("私人原件位置不在书籍卷内"));
        }
        zip.start_file(format!("books/{name}"), opts)
            .map_err(bad_zip)?;
        let (size, actual) = copy(File::open(real)?, &mut zip, limit - total, job)?;
        if &actual != expected {
            return Err(Error::conflict("私人原件已变化，备份未发布"));
        }
        total += size;
    }
    zip.start_file("manifest.json", opts).map_err(bad_zip)?;
    serde_json::to_writer(
        &mut zip,
        &Manifest {
            format: "reader-rs-backup-v1".into(),
            schema,
            database_sha256,
            acquired: files.len(),
        },
    )
    .map_err(Error::internal)?;
    let output = zip.finish().map_err(bad_zip)?;
    output.sync_all()?;
    if output.metadata()?.len() > limit {
        return Err(limit_error());
    }
    Ok(())
}
// Only derive extraction paths from the validated database, never from ZIP member names.
pub fn verify(
    path: &Path,
    stage: &Path,
    extract: bool,
    limit: u64,
    expected: Option<&str>,
    job: &Job,
) -> Result<Info> {
    let (bytes, sha256) = digest(path, limit, job)?;
    if expected.is_some_and(|s| !s.eq_ignore_ascii_case(&sha256)) {
        return Err(Error::bad("备份包 SHA-256 与预期不符"));
    }
    let mut zip = ZipArchive::new(File::open(path)?).map_err(bad_zip)?;
    if zip.len() < 2 || zip.len() > MAX_FILES {
        return Err(Error::bad("备份包的条目数量无效"));
    }
    let manifest: Manifest = {
        let mut raw = Vec::new();
        copy(
            zip.by_name("manifest.json").map_err(bad_zip)?,
            &mut raw,
            8192,
            job,
        )?;
        serde_json::from_slice(&raw).map_err(|_| Error::bad("备份清单损坏"))?
    };
    if manifest.format != "reader-rs-backup-v1" {
        return Err(Error::bad("无法识别备份格式"));
    }
    private_dir(&stage.join("data"))?;
    let db = stage.join(DB);
    let mut sqlite = private_file(&db)?;
    let (mut total, hash) = copy(zip.by_name(DB).map_err(bad_zip)?, &mut sqlite, limit, job)?;
    sqlite.sync_all()?;
    drop(sqlite);
    if hash != manifest.database_sha256 {
        return Err(Error::bad("数据库快照摘要与清单不符"));
    }
    let (schema, files) = inspect(&db)?;
    if schema != manifest.schema || files.len() != manifest.acquired || zip.len() != files.len() + 2
    {
        return Err(Error::bad("备份清单与快照不符"));
    }
    if extract {
        private_dir(&stage.join("books"))?
    }
    for (name, hash) in files {
        let entry = format!("books/{name}");
        let input = zip.by_name(&entry).map_err(bad_zip)?;
        let (n, actual) = if extract {
            let dest = stage.join(&entry);
            fs::create_dir_all(dest.parent().unwrap())?;
            let mut out = private_file(&dest)?;
            let result = copy(input, &mut out, limit - total, job)?;
            out.sync_all()?;
            result
        } else {
            copy(input, io::sink(), limit - total, job)?
        };
        if actual != hash {
            return Err(Error::bad("私人书籍原件摘要不符"));
        }
        total += n;
    }
    Ok(Info {
        bytes,
        sha256,
        schema,
        acquired: manifest.acquired,
    })
}
pub fn restore(path: &Path, to: &Path, expected: &str, job: &Job) -> Result<Info> {
    if !hex_hash(expected) {
        return Err(Error::bad("需要独立保存的备份 SHA-256"));
    }
    let parent = to
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let stage = workspace(parent)?;
    let info = verify(path, stage.path(), true, MAX_LIMIT, Some(expected), job)?;
    private_dir(to).map_err(|e| {
        if e.kind() == io::ErrorKind::AlreadyExists {
            Error::conflict("恢复目录已存在，请指定新的目录")
        } else {
            e.into()
        }
    })?;
    if let Err(e) = fs::rename(stage.path().join("books"), to.join("books")) {
        let _ = fs::remove_dir(to);
        return Err(e.into());
    }
    if let Err(e) = fs::rename(stage.path().join("data"), to.join("data")) {
        let _ = fs::rename(to.join("books"), stage.path().join("books"));
        let _ = fs::remove_dir(to);
        return Err(e.into());
    }
    Ok(info)
}
pub fn input_dir(root: &Path, id: &str) -> Result<PathBuf> {
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::bad("本地备份标识无效"));
    }
    let dir = root.join(id);
    crate::upload_io::ordinary(&dir)?;
    let file = dir.join("reader-rs.zip");
    crate::upload_io::ordinary(&file)?;
    Ok(dir)
}
