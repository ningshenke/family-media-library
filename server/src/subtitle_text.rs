use crate::db::{Error, Result};
use std::{fmt::Write, path::Path};

pub const MAX_BYTES: usize = 4 * 1024 * 1024;

pub fn format(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?;
    if ext.eq_ignore_ascii_case("srt") {
        Some("SRT")
    } else if ext.eq_ignore_ascii_case("ass") || ext.eq_ignore_ascii_case("ssa") {
        Some("ASS")
    } else if ext.eq_ignore_ascii_case("vtt") {
        Some("WebVTT")
    } else {
        None
    }
}

// Accept SubRip hours and WebVTT's optional hours; always emit milliseconds.
fn clock(value: &str, srt: bool) -> Option<u64> {
    let (time, ms) = value.rsplit_once(if srt && value.contains(',') { ',' } else { '.' })?;
    fn number(s: &str) -> Option<u64> {
        (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            .then(|| s.parse().ok())
            .flatten()
    }
    if ms.len() != 3 {
        return None;
    }
    let mut fields = time.rsplit(':');
    let seconds = fields.next()?;
    let minutes = fields.next()?;
    let hours = fields.next().unwrap_or("00");
    if fields.next().is_some()
        || seconds.len() != 2
        || minutes.len() != 2
        || number(seconds)? >= 60
        || number(minutes)? >= 60
        || hours.len() > 6
    {
        return None;
    }
    Some(((number(hours)? * 60 + number(minutes)?) * 60 + number(seconds)?) * 1000 + number(ms)?)
}

fn timestamp(ms: u64) -> String {
    format!(
        "{:02}:{:02}:{:02}.{:03}",
        ms / 3600000,
        ms / 60000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

pub fn normalize(bytes: &[u8], format: &str) -> Result<String> {
    if bytes.len() > MAX_BYTES {
        return Err(Error::bad("每条字幕最多 4 MiB"));
    }
    let text = crate::format::decode_txt(bytes).map_err(|_| Error::bad("无法解码字幕文本"))?;
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    if format == "ASS" {
        if text.len() > MAX_BYTES
            || text.contains('\0')
            || !text
                .lines()
                .any(|s| s.trim().eq_ignore_ascii_case("[Script Info]"))
            || !text
                .lines()
                .any(|s| s.trim().eq_ignore_ascii_case("[Events]"))
            || !text
                .lines()
                .any(|s| s.trim_start().to_ascii_lowercase().starts_with("dialogue:"))
        {
            return Err(Error::bad("ASS 字幕需要脚本信息、事件区及有效的对白"));
        }
        return Ok(text);
    }
    let srt = format == "SRT";
    let mut lines = text.lines().peekable();
    if !srt {
        let header = lines.next().unwrap_or_default();
        if !(header == "WEBVTT" || header.starts_with("WEBVTT ") || header.starts_with("WEBVTT\t"))
        {
            return Err(Error::bad("缺少 WEBVTT 文件头"));
        }
        while lines.next_if(|l| !l.trim().is_empty()).is_some() {}
    }
    let mut output = String::from("WEBVTT\n\n");
    let mut count = 0;
    while let Some(first) = lines.next() {
        if first.trim().is_empty() {
            continue;
        }
        if !srt
            && (matches!(first, "NOTE" | "STYLE" | "REGION")
                || first.starts_with("NOTE ")
                || first.starts_with("NOTE\t"))
        {
            while lines.next_if(|l| !l.trim().is_empty()).is_some() {}
            continue;
        }
        let timing = if first.contains("-->") {
            first
        } else {
            lines.next().unwrap_or_default()
        };
        let invalid = || Error::bad(format!("第 {} 条字幕的时间格式无效", count + 1));
        let (start, tail) = timing.split_once("-->").ok_or_else(invalid)?;
        let mut tail = tail.split_whitespace();
        let start = clock(start.trim(), srt).ok_or_else(invalid)?;
        let end = clock(tail.next().unwrap_or_default(), srt).ok_or_else(invalid)?;
        if end <= start {
            return Err(invalid());
        }
        count += 1;
        if count > 32768 {
            return Err(Error::bad("字幕条数超过 32768"));
        }
        write!(output, "{} --> {}", timestamp(start), timestamp(end)).unwrap();
        if !srt {
            for setting in tail.filter(|s| {
                ["line:", "position:", "size:", "align:", "vertical:"]
                    .iter()
                    .any(|p| s.starts_with(p))
            }) {
                write!(output, " {setting}").unwrap();
            }
        }
        output.push('\n');
        for line in lines.by_ref() {
            if line.trim().is_empty() {
                break;
            }
            output.push_str(line);
            output.push('\n');
        }
        output.push('\n');
    }
    if count == 0 {
        return Err(Error::bad("未找到带起止时间的字幕"));
    }
    Ok(output)
}
