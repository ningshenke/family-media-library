use crate::{
    auth::digest,
    db::{Error, Result},
};
use rusqlite::{Connection, Transaction, params};
use std::{
    collections::HashSet,
    fs,
    io::{BufRead, BufReader, Cursor, Read, Seek, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use zip::{ZipWriter, write::SimpleFileOptions};

const RAW_LIMIT: usize = 96 * 1024 * 1024;
const CACHE_LIMIT: usize = 144 * 1024 * 1024;
const CONTAINER: &str = r#"<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;
fn invalid() -> Error {
    Error::bad("Kindle 文件结构不完整或不受支持")
}
fn protected() -> Error {
    Error::bad("此 Kindle 原件受 DRM 保护，请选择无 DRM 文件")
}

fn check_source(data: &[u8]) -> Result<()> {
    if data.len() < 86 || data.get(60..68) != Some(b"BOOKMOBI") {
        return Err(invalid());
    }
    let count = u16::from_be_bytes([data[76], data[77]]) as usize;
    if count == 0 || data.len() < 78 + count * 8 {
        return Err(invalid());
    }
    let mut offsets = Vec::with_capacity(count + 1);
    for r in data[78..78 + count * 8].chunks_exact(8) {
        let offset = u32::from_be_bytes(r[..4].try_into().map_err(|_| invalid())?) as usize;
        if offset < 78 + count * 8
            || offset >= data.len()
            || offsets.last().is_some_and(|last| *last >= offset)
        {
            return Err(invalid());
        }
        offsets.push(offset);
    }
    offsets.push(data.len());
    let mut boundary = false;
    for (index, span) in offsets.windows(2).enumerate() {
        let record = &data[span[0]..span[1]];
        if index == 0 || (boundary && record.get(16..20) == Some(b"MOBI")) {
            if record.len() < 40 || record.get(16..20) != Some(b"MOBI") {
                return Err(invalid());
            }
            if record[12..14] != [0, 0] {
                return Err(protected());
            }
        }
        // Hybrid books can also have a later BOUNDARY introducing a CONT metadata section.
        boundary = record == b"BOUNDARY";
    }
    Ok(())
}

pub fn convert(source: &[u8]) -> Result<Vec<u8>> {
    check_source(source)?;
    let mut original = tempfile::NamedTempFile::new()?;
    original.write_all(source)?;
    original.flush()?;
    let input = fs::File::open(original.path())?;
    let mut output = tempfile::tempfile()?;
    let executable = std::env::var_os("READER_RS_KINDLE_EXTRACT")
        .unwrap_or_else(|| "/usr/local/bin/reader-kindle-extract".into());
    let mut child = Command::new(executable)
        .env_clear()
        .stdin(input)
        .stdout(output.try_clone()?)
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| {
            eprintln!("Kindle worker startup: {e}");
            Error(
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                "Kindle 解析组件未就绪，请使用正式 Docker 镜像或配置解析组件".into(),
            )
        })?;
    let start = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if start.elapsed() > Duration::from_secs(35) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Error::bad("Kindle 解析超时"));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    if !status.success() {
        return Err(match status.code() {
            Some(3) => protected(),
            Some(5) => Error::internal("Kindle worker confinement unavailable"),
            Some(2) => invalid(),
            _ => Error::bad("Kindle 解析中止或超过资源上限"),
        });
    }
    if output.metadata()?.len() > ((RAW_LIMIT + 1024 * 1024) as u64) {
        return Err(Error::bad("Kindle 资源展开超过限制"));
    }
    output.rewind()?;
    pack(BufReader::new(output))
}

fn pack(mut input: impl BufRead) -> Result<Vec<u8>> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    // Stored parts and fixed header metadata make independently rebuilt editions byte-for-byte reproducible.
    let options = SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)
        .last_modified_time(zip::DateTime::default())
        .unix_permissions(0o644);
    for (name, value) in [
        ("mimetype", "application/epub+zip"),
        ("META-INF/container.xml", CONTAINER),
    ] {
        zip.start_file(name, options).map_err(Error::internal)?;
        zip.write_all(value.as_bytes())?;
    }
    let mut seen = HashSet::new();
    let mut size = 0;
    loop {
        let mut line = String::new();
        input.by_ref().take(96).read_line(&mut line)?;
        if line == "END\n" {
            break;
        }
        let (name, length) = line
            .strip_suffix('\n')
            .and_then(|s| s.split_once(' '))
            .ok_or_else(invalid)?;
        let len = length.parse::<usize>().map_err(|_| invalid())?;
        if len > 16 * 1024 * 1024
            || seen.len() >= 8192
            || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'.')
            || name.starts_with('.')
            || !seen.insert(name.to_owned())
        {
            return Err(invalid());
        }
        let mut bytes = vec![0; len];
        input.read_exact(&mut bytes)?;
        if name.ends_with(".html") || name.ends_with(".xhtml") {
            bytes = crate::kindle_html::xhtml(&bytes)?.into_bytes();
        }
        size += bytes.len();
        if size > CACHE_LIMIT - 1024 * 1024 {
            return Err(Error::bad("Kindle 排版资源过大"));
        }
        zip.start_file(format!("OEBPS/{name}"), options)
            .map_err(Error::internal)?;
        zip.write_all(&bytes)?;
    }
    if !seen.contains("content.opf") || !input.fill_buf()?.is_empty() {
        return Err(invalid());
    }
    Ok(zip.finish().map_err(Error::internal)?.into_inner())
}

fn cache_root(db: &Connection) -> Result<PathBuf> {
    if let Some(root) = std::env::var_os("KINDLE_CACHE_DIR") {
        return Ok(PathBuf::from(root));
    }
    let parent = db
        .path()
        .and_then(|s| Path::new(s).parent())
        .ok_or_else(|| Error::internal("Kindle cache path unavailable"))?;
    Ok(parent.join("cache/kindle-v1"))
}
fn put(root: &Path, sha: &str, bytes: &[u8]) -> Result<()> {
    fs::create_dir_all(root)?;
    let mut staged = tempfile::NamedTempFile::new_in(root)?;
    staged.write_all(bytes)?;
    staged.flush()?;
    staged
        .persist(root.join(format!("{sha}.epub")))
        .map_err(|e| Error::internal(e.error))?;
    Ok(())
}

pub fn store(tx: &Transaction, id: &str, bytes: &[u8]) -> Result<()> {
    let sha = digest(bytes);
    put(&cache_root(tx)?, &sha, bytes)?;
    tx.execute(
        "INSERT INTO kindle_renditions(book,digest) VALUES(?,?) ON CONFLICT(book) DO NOTHING",
        params![id, sha],
    )?;
    Ok(())
}

pub fn publication(db: &Connection, id: &str, source: &[u8]) -> Result<Vec<u8>> {
    let expected: String = db.query_row(
        "SELECT digest FROM kindle_renditions WHERE book=?",
        [id],
        |r| r.get(0),
    )?;
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::internal("Invalid Kindle cache digest"));
    }
    let root = cache_root(db)?;
    let path = root.join(format!("{expected}.epub"));
    if let Ok(file) = fs::File::open(path)
        && file.metadata()?.len() <= CACHE_LIMIT as u64
    {
        let mut bytes = Vec::new();
        file.take(CACHE_LIMIT as u64 + 1).read_to_end(&mut bytes)?;
        if digest(&bytes) == expected {
            return Ok(bytes);
        }
    }
    let bytes = convert(source)?;
    if digest(&bytes) != expected {
        return Err(Error::conflict(
            "重建的 Kindle 排版与已有索引不一致，请恢复原版本的排版缓存或组件",
        ));
    }
    put(&root, &expected, &bytes)?;
    Ok(bytes)
}
