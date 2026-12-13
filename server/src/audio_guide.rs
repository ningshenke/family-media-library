use crate::{
    db::{Error, Result},
    upload_directory::Directory,
    video_scan::modified_ns,
};
use axum::{Json, http::StatusCode};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;

pub(crate) const MAX_TEXT: usize = 65536;
static WORKERS: Semaphore = Semaphore::const_new(3);
pub(crate) struct Source {
    pub file: File,
    pub id: String,
    pub mime: String,
    pub size: u64,
    pub stamp: i64,
    pub root: PathBuf,
    pub path: PathBuf,
}
#[derive(Serialize)]
struct Cue {
    ms: u64,
    text: String,
}

fn sidecar(source: &Source) -> Option<String> {
    let path = source.path.with_extension("lrc");
    let parent = path
        .parent()?
        .strip_prefix(&source.root)
        .ok()?
        .to_str()?
        .replace(std::path::MAIN_SEPARATOR, "/");
    let dir = Directory::existing(&source.root, &parent).ok()?;
    let child = dir.child(path.file_name()?.to_str()?);
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(not(target_os = "linux"))]
    {
        // Missing lyrics are normal. Avoid logging every absent .lrc as a
        // server I/O failure while still rejecting redirected sidecars.
        if child.canonicalize().ok()? != child {
            return None;
        }
    }
    let file = options.open(child).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_TEXT as u64 {
        return None;
    }
    let mut data = Vec::new();
    file.take(MAX_TEXT as u64 + 1).read_to_end(&mut data).ok()?;
    if data.len() > MAX_TEXT {
        return None;
    }
    decode_lyric(&data)
}

pub(crate) fn lyric_document(bytes: &[u8]) -> Result<Value> {
    let raw = decode_lyric(bytes).ok_or_else(|| Error::bad("歌词为空或编码无效"))?;
    let (lines, text) = lyrics(&raw);
    if lines.is_empty() && text.is_empty() {
        return Err(Error::bad("未找到歌词正文"));
    }
    Ok(json!({"lines":lines,"text":text}))
}

fn decode_lyric(data: &[u8]) -> Option<String> {
    let text = if let Some((encoding, skip)) = encoding_rs::Encoding::for_bom(data) {
        encoding
            .decode_without_bom_handling_and_without_replacement(&data[skip..])?
            .into_owned()
    } else if let Ok(text) = std::str::from_utf8(data) {
        text.to_owned()
    } else {
        encoding_rs::GB18030
            .decode_without_bom_handling_and_without_replacement(data)?
            .into_owned()
    };
    (!text.trim().is_empty() && !text.contains('\0')).then_some(text)
}

fn embedded(source: &Source) -> Option<(String, Vec<Cue>)> {
    let demux = match source.mime.as_str() {
        "audio/mpeg" => "mp3",
        "audio/mp4" => "mov",
        "audio/wav" => "wav",
        "audio/flac" => "flac",
        "audio/ogg" => "ogg",
        _ => return None,
    };
    let mut out = tempfile::tempfile().ok()?;
    let helper = std::env::current_exe().ok()?.with_file_name(format!(
        "reader-audio-guide{}",
        std::env::consts::EXE_SUFFIX
    ));
    let mut child = Command::new(helper)
        .arg(demux)
        .env_clear()
        .stdin(source.file.try_clone().ok()?)
        .stdout(out.try_clone().ok()?)
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(7);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return None,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    out.seek(SeekFrom::Start(0)).ok()?;
    let mut raw = Vec::new();
    out.take(512 * 1024 + 1).read_to_end(&mut raw).ok()?;
    if raw.len() > 512 * 1024 || raw.pop() != Some(0) {
        return None;
    }
    let mut fields = raw.split(|b| *b == 0);
    let lyric = String::from_utf8_lossy(fields.next()?).into_owned();
    let mut chapters = Vec::new();
    while let (Some(time), Some(title)) = (fields.next(), fields.next()) {
        let ms = std::str::from_utf8(time).ok()?.parse::<u64>().ok()?;
        let title = String::from_utf8_lossy(title);
        let text = if title.trim().is_empty() {
            format!("第 {} 章", chapters.len() + 1)
        } else {
            title.trim().to_string()
        };
        chapters.push(Cue { ms, text });
    }
    chapters.sort_by_key(|c| c.ms);
    chapters.dedup_by_key(|c| c.ms);
    Some((lyric, chapters))
}

fn timestamp(tag: &str) -> Option<i64> {
    let (minutes, rest) = tag.split_once(':')?;
    let (seconds, fraction) = rest.split_once('.').unwrap_or((rest, ""));
    if minutes.is_empty()
        || minutes.len() > 6
        || seconds.len() != 2
        || fraction.len() > 3
        || ![minutes, seconds, fraction]
            .iter()
            .all(|s| s.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let secs = seconds.parse::<i64>().ok()?;
    if secs >= 60 {
        return None;
    }
    Some(
        (minutes.parse::<i64>().ok()? * 60 + secs) * 1000
            + fraction.parse::<i64>().unwrap_or(0) * 10i64.pow(3 - fraction.len() as u32),
    )
}

fn lyrics(raw: &str) -> (Vec<Cue>, String) {
    let mut offset = 0i64;
    let mut lines = Vec::new();
    let mut plain = Vec::new();
    let mut bytes = 0;
    for line in raw.lines() {
        let mut rest = line.trim();
        if let Some(tag) = rest.strip_prefix('[').and_then(|s| s.strip_suffix(']'))
            && let Some((key, value)) = tag.split_once(':')
            && key.bytes().all(|b| b.is_ascii_alphabetic())
        {
            if key.eq_ignore_ascii_case("offset") {
                offset = value.trim().parse::<i32>().unwrap_or(0) as i64;
            }
            continue;
        }
        let mut times = Vec::new();
        while let Some((tag, tail)) = rest.strip_prefix('[').and_then(|s| s.split_once(']')) {
            let Some(ms) = timestamp(tag) else { break };
            if times.len() < 512 {
                times.push(ms);
            }
            rest = tail.trim_start();
        }
        if times.is_empty() {
            plain.push(rest);
            continue;
        }
        for ms in times {
            if lines.len() >= 2048 || bytes + rest.len() > MAX_TEXT {
                break;
            }
            bytes += rest.len();
            lines.push(Cue {
                ms: ms as u64,
                text: rest.to_owned(),
            });
        }
    }
    for cue in &mut lines {
        cue.ms = (cue.ms as i64 - offset).max(0) as u64;
    }
    lines.sort_by_key(|c| c.ms);
    // Bilingual lines at the same instant share one selectable cue.
    let mut merged: Vec<Cue> = Vec::new();
    for cue in lines {
        if let Some(last) = merged.last_mut()
            && last.ms == cue.ms
        {
            if !cue.text.is_empty() && last.text != cue.text {
                if !last.text.is_empty() {
                    last.text.push('\n');
                }
                last.text.push_str(&cue.text);
            }
        } else {
            merged.push(cue);
        }
    }
    let text = if merged.is_empty() {
        plain.join("\n").trim().to_owned()
    } else {
        String::new()
    };
    (merged, text)
}

pub(crate) async fn read(source: Source) -> Result<Json<Value>> {
    let permit = tokio::time::timeout(Duration::from_secs(3), WORKERS.acquire())
        .await
        .ok()
        .and_then(|v| v.ok())
        .ok_or_else(|| {
            Error(
                StatusCode::SERVICE_UNAVAILABLE,
                "音频资料读取繁忙，请稍后再试".into(),
            )
        })?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let extracted = embedded(&source);
        let local = sidecar(&source)
            .map(|raw| lyrics(&raw))
            .filter(|(lines, text)| !lines.is_empty() || !text.is_empty());
        if extracted.is_none() && local.is_none() {
            return Err(Error::bad("暂时无法读取此原件的歌词或章节"));
        }
        let (embedded_text, chapters) = extracted.unwrap_or_default();
        let (lines, text) = local.unwrap_or_else(|| lyrics(&embedded_text));
        let meta = source.file.metadata()?;
        if meta.len() != source.size || modified_ns(&meta)? != source.stamp {
            return Err(Error::conflict("音频已变化，请重新扫描"));
        }
        Ok(Json(json!({
            "etag":format!("\"{}\"",source.id),"lines":lines,"text":text,"chapters":chapters
        })))
    })
    .await
    .map_err(Error::internal)?
}
