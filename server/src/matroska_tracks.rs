use crate::{
    db::{Error, Result},
    subtitle_text::MAX_BYTES,
    video_stream::Original,
    video_subtitle::Track,
};
use axum::{body::Bytes, http::StatusCode};
use std::{
    collections::VecDeque,
    io::{Read, Seek},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tokio::sync::{Mutex as AsyncMutex, Semaphore};

pub(crate) const PROBE_BYTES: usize = 65536;
const CACHE_BYTES: usize = 32 * 1024 * 1024;
const MAX_TRACKS: u8 = 64;

pub fn supported() -> bool {
    crate::video_worker::Worker::Captions.available()
}

pub fn index(video: &str, id: &str) -> Option<u8> {
    let (source, slot) = id.strip_prefix("mkv-")?.rsplit_once('-')?;
    let n: u8 = slot.parse().ok()?;
    (source == video && n < MAX_TRACKS && slot == n.to_string()).then_some(n)
}

struct Entry {
    video: String,
    track: Option<u8>,
    bytes: Bytes,
}

struct Worker {
    active: AsyncMutex<()>,
    queue: Semaphore,
}

impl Default for Worker {
    fn default() -> Self {
        Self {
            active: AsyncMutex::new(()),
            queue: Semaphore::new(8),
        }
    }
}

#[derive(serde::Serialize)]
pub struct AudioTrack {
    pub index: u8,
    pub label: String,
    pub name: String,
    pub codec: String,
    pub playable: bool,
    pub transcode: bool,
    pub default: bool,
}

#[derive(Default)]
pub struct Directory {
    pub audio: Vec<AudioTrack>,
    pub subtitles: Vec<Track>,
    pub video_codec: Option<String>,
}

#[derive(Default)]
pub struct Cache {
    entries: Mutex<VecDeque<Entry>>,
    probe: Worker,
    extract: Worker,
}

impl Cache {
    fn cached(&self, video: &str, track: Option<u8>) -> Result<Option<Bytes>> {
        let mut cache = self.entries.lock().map_err(Error::internal)?;
        let Some(i) = cache
            .iter()
            .position(|e| e.video == video && e.track == track)
        else {
            return Ok(None);
        };
        let entry = cache.remove(i).unwrap();
        let bytes = entry.bytes.clone();
        cache.push_back(entry);
        Ok(Some(bytes))
    }

    async fn load(&self, video: &str, source: &Original, track: Option<u8>) -> Result<Bytes> {
        if let Some(bytes) = self.cached(video, track)? {
            return Ok(bytes);
        }
        let worker = if track.is_some() {
            &self.extract
        } else {
            &self.probe
        };
        let _slot = worker.queue.try_acquire().map_err(|_| {
            Error(
                StatusCode::TOO_MANY_REQUESTS,
                "影片轨道处理队列已满，请稍后重试".into(),
            )
        })?;
        let _worker = worker.active.lock().await;
        if let Some(bytes) = self.cached(video, track)? {
            return Ok(bytes);
        }
        let max_bytes = if track.is_some() {
            MAX_BYTES
        } else {
            PROBE_BYTES
        };
        let mut output = tempfile::tempfile()?;
        let mut child = crate::video_worker::Worker::Captions
            .command()?
            .arg(
                crate::video_remux::demuxer(&source.mime)
                    .ok_or_else(|| Error::bad("不支持的视频容器"))?,
            )
            .arg(
                track
                    .map(|n| n.to_string())
                    .unwrap_or_else(|| "list".into()),
            )
            .stdin(Stdio::from(source.file.try_clone()?))
            .stdout(Stdio::from(output.try_clone()?))
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| {
                Error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "影片轨道组件不可用，请检查家庭库安装".into(),
                )
            })?;
        let seconds = if track.is_some() { 300 } else { 30 };
        let status = tokio::time::timeout(Duration::from_secs(seconds), child.wait())
            .await
            .map_err(|_| Error(StatusCode::GATEWAY_TIMEOUT, "读取影片轨道超时".into()))??;
        if !status.success() {
            return Err(match status.code() {
                Some(3) => Error(StatusCode::NOT_FOUND, "没有这条受支持的内嵌字幕".into()),
                Some(4) => Error::bad("内嵌字幕超过空间或条数上限"),
                _ => Error::bad("影片轨道无法解析或超过处理时限"),
            });
        }
        source.check_metadata()?;
        let bytes = tokio::task::spawn_blocking(move || -> Result<Bytes> {
            output.rewind()?;
            let mut result = Vec::new();
            output.take(max_bytes as u64 + 1).read_to_end(&mut result)?;
            if result.len() > max_bytes {
                return Err(Error::bad("内嵌字幕超过大小上限"));
            }
            if track.is_some()
                && (!result.starts_with(b"WEBVTT\n\n") || std::str::from_utf8(&result).is_err())
            {
                return Err(Error::bad("内嵌字幕的编码无效"));
            }
            Ok(Bytes::from(result))
        })
        .await
        .map_err(Error::internal)??;
        self.remember(video, track, bytes)
    }

    fn remember(&self, video: &str, track: Option<u8>, bytes: Bytes) -> Result<Bytes> {
        let mut cache = self.entries.lock().map_err(Error::internal)?;
        cache.retain(|e| e.video != video || e.track != track);
        let mut size = bytes.len() + cache.iter().map(|e| e.bytes.len()).sum::<usize>();
        while size > CACHE_BYTES || cache.len() >= 128 {
            if let Some(old) = cache.pop_front() {
                size -= old.bytes.len();
            } else {
                break;
            }
        }
        cache.push_back(Entry {
            video: video.to_owned(),
            track,
            bytes: bytes.clone(),
        });
        Ok(bytes)
    }

    pub async fn tracks(&self, video: &str, source: &Original) -> Result<Vec<Track>> {
        Ok(self.directory(video, source).await?.subtitles)
    }

    pub fn remember_tracks(&self, video: &str, data: Bytes) -> Result<Vec<Track>> {
        let tracks = Self::parse(video, &data)?.subtitles;
        self.remember(video, None, data)?;
        Ok(tracks)
    }

    pub fn cached_tracks(&self, video: &str) -> Result<Option<Vec<Track>>> {
        self.cached(video, None)?
            .map(|data| Self::parse(video, &data).map(|d| d.subtitles))
            .transpose()
    }

    pub async fn directory(&self, video: &str, source: &Original) -> Result<Directory> {
        let data = self.load(video, source, None).await?;
        Self::parse(video, &data)
    }

    fn parse(video: &str, data: &[u8]) -> Result<Directory> {
        let mut tracks = Directory::default();
        if data.is_empty() {
            return Ok(tracks);
        }
        let invalid = || Error::bad("影片轨道目录无效");
        let mut fields = data
            .strip_suffix(&[0])
            .ok_or_else(invalid)?
            .split(|&b| b == 0);
        while let Some(slot) = fields.next() {
            let index: u8 = std::str::from_utf8(slot)
                .ok()
                .and_then(|s| s.parse().ok())
                .filter(|&n| n < MAX_TRACKS)
                .ok_or_else(invalid)?;
            let codec =
                std::str::from_utf8(fields.next().ok_or_else(invalid)?).map_err(|_| invalid())?;
            let language = label(fields.next().ok_or_else(invalid)?);
            let title = label(fields.next().ok_or_else(invalid)?);
            let flags: u32 = std::str::from_utf8(fields.next().ok_or_else(invalid)?)
                .ok()
                .and_then(|s| s.parse().ok())
                .ok_or_else(invalid)?;
            let language = match language.as_str() {
                "chi" | "zho" | "zh" => "中文",
                "eng" | "en" => "英语",
                "jpn" | "ja" => "日语",
                "und" => "",
                other => other,
            };
            if let Some(video_codec) = codec.strip_prefix("video/") {
                if tracks.video_codec.replace(video_codec.to_owned()).is_some() {
                    tracks.video_codec = Some("multiple".into());
                }
                continue;
            }
            let audio = codec.strip_prefix("audio/");
            let kind = if audio.is_some() {
                "音轨"
            } else {
                "内嵌轨"
            };
            let mut names = vec![format!("{kind} {}", index + 1)];
            if !language.is_empty() {
                names.push(language.to_owned());
            }
            if !title.is_empty() && title != language {
                names.push(title);
            }
            let description_end = names.len();
            names.push(if let Some(codec) = audio {
                codec.to_ascii_uppercase()
            } else if let Some(picture) = codec.strip_prefix("picture/") {
                match picture {
                    "hdmv_pgs_subtitle" => "PGS 图形字幕",
                    "dvd_subtitle" => "DVD 图形字幕",
                    "dvb_subtitle" => "DVB 图形字幕",
                    _ => return Err(invalid()),
                }
                .into()
            } else if codec == "ASS" {
                "ASS 文本".into()
            } else {
                codec.into()
            });
            if flags & 1 != 0 {
                names.push("默认".into());
            }
            if let Some(codec) = audio {
                let transcode = matches!(
                    codec,
                    "ac3"
                        | "eac3"
                        | "opus"
                        | "vorbis"
                        | "mp3"
                        | "flac"
                        | "dts"
                        | "alac"
                        | "pcm_s16le"
                        | "pcm_s24le"
                );
                let playable = codec == "aac" || transcode;
                if transcode {
                    names.push("转为 AAC".into());
                } else if !playable {
                    names.push("需转码".into());
                }
                tracks.audio.push(AudioTrack {
                    index,
                    name: names[1..description_end].join(" · "),
                    codec: codec.to_ascii_uppercase(),
                    label: names.join(" · "),
                    playable,
                    transcode,
                    default: flags & 1 != 0,
                });
                continue;
            }
            if flags & 64 != 0 {
                names.push("强制".into());
            }
            tracks.subtitles.push(Track {
                id: format!("mkv-{video}-{index}"),
                label: names.join(" · "),
                uploaded: false,
                picture: codec.starts_with("picture/"),
                styled: codec == "ASS",
                timed_text: codec == "Timed Text",
            });
        }
        Ok(tracks)
    }

    pub async fn text(&self, video: &str, source: &Original, index: u8) -> Result<Bytes> {
        self.load(video, source, Some(index)).await
    }
}

fn label(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .to_owned()
}
