use super::{Job, Manager, archive, dav};
use crate::db::{Error, Result};
use std::{
    env, fs,
    path::{Path, PathBuf},
};
fn required_env(key: &str) -> Result<String> {
    env::var(key).map_err(|_| Error::bad(format!("缺少 {key}")))
}
fn recovery_config(url: &str) -> Result<dav::Config> {
    let password = match env::var_os("WEBDAV_PASSWORD_FILE") {
        Some(path) => fs::read_to_string(path)?
            .trim_end_matches(['\r', '\n'])
            .to_string(),
        None => required_env("WEBDAV_PASSWORD")?,
    };
    Ok(dav::Config {
        url: url.into(),
        username: required_env("WEBDAV_USERNAME")?,
        password,
        limit_mib: 4095,
    })
}
pub async fn cli(args: &[String]) -> Result<()> {
    let job = Job::new();
    let cancellation = job.cancel.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            cancellation.send_replace(true);
        }
    });
    match args {
        [cmd, package, hash] if cmd == "verify-backup" => {
            if !archive::hex_hash(hash) {
                return Err(Error::bad("需要完整的 SHA-256"));
            }
            let tmp = archive::workspace(&env::temp_dir())?;
            let info = archive::verify(
                Path::new(package),
                tmp.path(),
                false,
                archive::MAX_LIMIT,
                Some(hash),
                &job,
            )?;
            println!(
                "schema={} acquired={} bytes={} sha256={}",
                info.schema, info.acquired, info.bytes, info.sha256
            );
        }
        [cmd, package, hash, directory] if cmd == "restore-backup" => {
            let info = archive::restore(Path::new(package), Path::new(directory), hash, &job)?;
            println!(
                "schema={} acquired={} sha256={}",
                info.schema, info.acquired, info.sha256
            );
        }
        [cmd, url, name, hash, directory] if cmd == "webdav-restore" => {
            let dest = Path::new(directory);
            if dest.try_exists()? {
                return Err(Error::conflict("恢复目录已存在，请使用新的目录"));
            }
            let parent = dest
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or(Path::new("."));
            let stage = archive::workspace(parent)?;
            let package = stage.path().join("reader-rs.zip");
            dav::Dav::new(recovery_config(url)?)?
                .download(name, &package, hash, &job)
                .await?;
            let info = archive::restore(&package, dest, hash, &job)?;
            println!(
                "schema={} acquired={} sha256={}",
                info.schema, info.acquired, info.sha256
            );
        }
        [cmd, input, name] if cmd == "webdav-upload" => {
            dav::name(name)?;
            let data =
                PathBuf::from(env::var_os("DATA_DIR").unwrap_or_else(|| ".runtime/data".into()))
                    .canonicalize()?;
            let manager = Manager::new(&data);
            let cfg = manager.required()?;
            let stage = archive::workspace(&manager.directory()?)?;
            let src = Path::new(input).canonicalize()?;
            let package = stage.path().join("reader-rs.zip");
            if src.is_dir() {
                let source = src.join("reader.sqlite3").canonicalize()?;
                if source == data.join("reader.sqlite3") {
                    return Err(Error::bad("请输入已生成的独立快照目录"));
                }
                let db = rusqlite::Connection::open_with_flags(
                    source,
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                )?;
                let snapshot = stage.path().join("snapshot.sqlite3");
                archive::snapshot(&db, &snapshot, cfg.limit(), &job)?;
                let books = PathBuf::from(
                    env::var_os("BOOKS_DIR").unwrap_or_else(|| ".runtime/books".into()),
                )
                .canonicalize()?;
                archive::pack(&snapshot, &books, &package, cfg.limit(), &job)?;
            } else {
                if fs::metadata(&src)?.len() > cfg.limit() {
                    return Err(Error::bad("备份包超过限制"));
                }
                archive::copy_package(&src, &package, cfg.limit(), &job)?;
            }
            let info = archive::verify(&package, stage.path(), false, cfg.limit(), None, &job)?;
            dav::Dav::new(cfg)?
                .upload(name, &package, info.bytes, &info.sha256, &job)
                .await?;
            println!("{name} bytes={} sha256={}", info.bytes, info.sha256);
        }
        _ => {
            return Err(Error::bad(
                "用法：restore-backup ZIP SHA256 新目录；webdav-upload 独立快照目录或ZIP 远端文件名；webdav-restore 目录URL 远端文件名 SHA256 新目录",
            ));
        }
    }
    Ok(())
}
