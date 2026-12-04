use crate::db::{Error, Result};
use axum::{
    body::{Bytes, to_bytes},
    extract::Request,
    http::StatusCode,
};
use std::{
    fs::{self, File, OpenOptions},
    io::{Seek, SeekFrom, Write},
    path::Path,
    time::Duration,
};

pub const CHUNK: usize = 4 * 1024 * 1024;
pub fn ordinary(path: &Path) -> Result<()> {
    if path.canonicalize()? != path {
        return Err(Error::conflict("上传目录或文件位置已改变"));
    }
    Ok(())
}
pub fn make_dir(path: &Path) -> Result<()> {
    match fs::create_dir(path) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e.into()),
    }
    ordinary(path)?;
    if !path.is_dir() {
        return Err(Error::conflict("上传目录已被占用"));
    }
    Ok(())
}
pub fn absent(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(false),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(e.into()),
    }
}

pub async fn read_chunk(request: Request) -> Result<Bytes> {
    let bytes = tokio::time::timeout(
        Duration::from_secs(120),
        to_bytes(request.into_body(), CHUNK),
    )
    .await
    .map_err(|_| {
        Error(
            StatusCode::REQUEST_TIMEOUT,
            "分片上传超时，可从已确认位置重试".into(),
        )
    })?
    .map_err(|_| {
        Error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "分片超过 4 MiB 或连接已中断".into(),
        )
    })?;
    if bytes.is_empty() {
        return Err(Error::bad("分片不能为空"));
    }

    Ok(bytes)
}
pub fn write_chunk(root: &Path, id: &str, name: &str, received: i64, bytes: &[u8]) -> Result<()> {
    make_dir(&root.join(".reader-uploads"))?;
    let dir = root.join(".reader-uploads").join(id);
    make_dir(&dir)?;
    let path = dir.join(name);
    let mut file = if absent(&path)? {
        if received != 0 {
            return Err(Error::conflict(
                "已确认的暂存文件缺失，请丢弃任务后重新上传",
            ));
        }
        File::create_new(&path)?
    } else {
        ordinary(&path)?;
        OpenOptions::new().write(true).open(&path)?
    };
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() < received as u64 {
        return Err(Error::conflict("暂存文件不完整，请丢弃任务后重新上传"));
    }
    // If a previous process stopped between fsync and the SQLite commit, only
    // the suffix beyond the acknowledged offset is disposable.
    if meta.len() > received as u64 {
        file.set_len(received as u64)?;
    }
    file.seek(SeekFrom::Start(received as u64))?;
    file.write_all(bytes)?;
    file.sync_all()?;

    Ok(())
}
