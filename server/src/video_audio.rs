use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
    matroska_tracks::AudioTrack,
    video, video_remux, video_stream,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize, Default)]
pub struct Playback {
    #[serde(default)]
    compatible: bool,
    #[serde(default)]
    copy: String,
    picture: Option<String>,
    #[serde(default)]
    styled: bool,
    #[serde(default, rename = "textTracks")]
    text_tracks: bool,
}
impl Playback {
    fn profile(&self, codec: Option<&str>) -> video_remux::Profile {
        use video_remux::Profile;
        if self.compatible {
            return Profile::H264;
        }
        match codec {
            Some("h264") => Profile::Remux,
            Some(name @ ("hevc" | "vp9" | "av1")) if self.copy.split(',').any(|v| v == name) => {
                Profile::Copy
            }
            _ => Profile::H264,
        }
    }
}

#[derive(Deserialize)]
pub struct Update {
    track: Option<u8>,
    revision: i64,
}

pub async fn choose(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(playback): Query<Playback>,
    Json(update): Json<Update>,
) -> Result<Json<Value>> {
    grant(store, id, session(&headers)?, Some(update), playback).await
}

fn choice(db: &Connection, uid: i64, id: &str) -> Result<(Option<u8>, i64)> {
    Ok(db
        .query_row(
            "SELECT stream,revision FROM video_audio_choices WHERE user_id=? AND video=?",
            params![uid, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or_default())
}

fn conflict() -> Error {
    Error::conflict("其他客户端已更改音轨，请重新打开影片后继续")
}

fn rendition(tracks: &[AudioTrack], selected: Option<u8>) -> Result<Option<u8>> {
    if let Some(slot) = selected {
        let track = tracks
            .iter()
            .find(|t| t.index == slot)
            .ok_or_else(|| Error::bad("影片中没有这条音轨"))?;
        if !track.playable {
            return Err(Error(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "所选音轨的编码暂不支持".into(),
            ));
        }
        return Ok(Some(slot));
    }
    if tracks.iter().any(|t| !t.playable || t.transcode) {
        return tracks
            .iter()
            .filter(|t| t.playable)
            // A film's default language takes priority over avoiding AAC conversion.
            .min_by_key(|t| (!t.default, t.transcode))
            .map(|t| Some(t.index))
            .ok_or_else(|| {
                Error(
                    StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    "此影片尚无可播放的音频编码".into(),
                )
            });
    }
    Ok(None)
}

pub(crate) async fn grant(
    store: Store,
    id: String,
    key: String,
    update: Option<Update>,
    playback: Playback,
) -> Result<Json<Value>> {
    let root = store.videos.clone();
    let lookup = id.clone();
    let lookup_key = key.clone();
    let requested = playback.compatible || update.is_some();
    let requested_picture = playback.picture.clone();
    let styled = playback.styled && crate::video_worker::STYLED;
    // Web players can switch timed text on the original stream. Download clients
    // request a self-contained MP4 using the existing selected-rendition protocol.
    let render_text = styled && !playback.text_tracks;
    let (source, previous, picture, external) = store
        .work(move |db| {
            let uid = user(db, &lookup_key)?.id;
            video::available(db, &lookup)?;
            let mime: String =
                db.query_row("SELECT mime FROM videos WHERE id=?", [&lookup], |r| {
                    r.get(0)
                })?;
            let previous = choice(db, uid, &lookup)?;
            let picture = match requested_picture.as_deref() {
                None | Some("off") => None,
                Some("selected") => db
                    .query_row(
                        "SELECT track FROM video_subtitle_choices WHERE user_id=? AND video=?",
                        params![uid, lookup],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .optional()?
                    .flatten(),
                Some(id) => {
                    if id.starts_with("mkv-") {
                        crate::media_settings::require_subtitles(db)?;
                        if crate::matroska_tracks::index(&lookup, id).is_none() {
                            return Err(Error::bad("字幕不属于这部影片"));
                        }
                    } else if !styled || id.len() != 64 {
                        return Err(Error::bad("无效的字幕标识"));
                    }
                    Some(id.to_owned())
                }
            };
            let picture = if picture.as_deref().is_some_and(|id| id.starts_with("mkv-"))
                && !crate::media_settings::enabled(db)?
            {
                None
            } else {
                picture
            };
            let external = match picture.as_deref() {
                Some(track) if styled && !track.starts_with("mkv-") => {
                    if let Some(label) = crate::video_subtitle::styled_file(db, &lookup, track)? {
                        Some((
                            label,
                            crate::video_subtitle::file_script(db, &root, &lookup, track)?,
                        ))
                    } else {
                        None
                    }
                }
                _ => None,
            };
            let source = if video_remux::needs_mp4(&mime)
                || (render_text
                    && video_remux::demuxer(&mime) == Some("mov")
                    && picture.as_deref().is_some_and(|id| id.starts_with("mkv-")))
                || requested
                || previous.0.is_some()
                || external.is_some()
            {
                Some(video_stream::original(db, &root, &lookup)?)
            } else {
                None
            };
            Ok((source, previous, picture, external))
        })
        .await?;
    if let Some(change) = &update {
        if source.is_none() {
            return Err(Error::bad("当前影片不支持选择 MKV 音轨"));
        }
        if change.revision != previous.1 {
            return Err(conflict());
        }
    }
    let selected = update.as_ref().map_or(previous.0, |change| change.track);
    let mut tracks = Vec::new();
    let mut variant = None;
    let mut profile = video_remux::Profile::Remux;
    let mut picture_label = None;
    let explicit_picture = !matches!(
        playback.picture.as_deref(),
        None | Some("off") | Some("selected")
    );
    if explicit_picture
        && external.is_none()
        && source
            .as_ref()
            .is_none_or(|s| video_remux::demuxer(&s.mime).is_none())
    {
        return Err(Error::bad("这部影片没有可绘制的图形字幕"));
    }
    if let Some(original) = &source {
        let directory = store.matroska_tracks.directory(&id, original).await?;
        profile = if video_remux::needs_mp4(&original.mime) {
            playback.profile(directory.video_codec.as_deref())
        } else {
            video_remux::Profile::H264
        };
        if let (Some((label, _)), Some(track)) = (&external, &picture) {
            profile = video_remux::Profile::ass(&id, track)?;
            picture_label = Some(label.clone());
        } else if let Some(track) = picture.as_ref().and_then(|id| {
            directory.subtitles.iter().find(|t| {
                t.id == *id && (t.picture || (styled && t.styled) || (render_text && t.timed_text))
            })
        }) {
            picture_label = Some(if track.styled {
                track.label.replace("ASS 文本", "ASS 原排版")
            } else {
                track.label.clone()
            });
            profile = if track.styled || track.timed_text {
                video_remux::Profile::ass(&id, &track.id)?
            } else {
                video_remux::Profile::Picture(
                    crate::matroska_tracks::index(&id, &track.id)
                        .ok_or_else(|| Error::bad("图形字幕编号无效"))?,
                )
            };
        }
        if explicit_picture && picture_label.is_none() {
            return Err(Error::bad("未找到可绘制的图形字幕"));
        }
        tracks = directory.audio;
        variant = rendition(&tracks, selected)?;
        if profile.encodes() && variant.is_none() {
            variant = tracks
                .iter()
                .filter(|t| t.playable)
                .min_by_key(|t| !t.default)
                .map(|t| t.index);
        }
        store
            .video_remux
            .prepare(
                &id,
                original,
                variant,
                profile,
                external.as_ref().map(|(_, text)| text.as_str()),
            )
            .await?;
    }
    let converted = tracks
        .iter()
        .any(|t| Some(t.index) == variant && t.transcode);
    let root = store.videos.clone();
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            video::available(&tx, &id)?;
            let mut revision = previous.1;
            let mode = if source.is_some() {
                video_stream::original(&tx, &root, &id)?;
                if choice(&tx, uid, &id)? != previous {
                    return Err(conflict());
                }
                if update.is_some() && selected != previous.0 {
                    revision += 1;
                    tx.execute(
                        "INSERT INTO video_audio_choices(user_id,video,stream,revision)
                     VALUES(?,?,?,?) ON CONFLICT(user_id,video) DO UPDATE SET
                     stream=excluded.stream,revision=excluded.revision",
                        params![uid, id, selected, revision],
                    )?;
                }
                if profile.encodes() {
                    "video-transcode"
                } else if converted {
                    "audio-transcode"
                } else {
                    "remux"
                }
            } else {
                "direct"
            };
            let progress = video::progress(&tx, uid, &id)?;
            let secret = video::ticket(&tx, &key, &id)?;
            if profile != video_remux::Profile::Remux {
                tx.execute(
                    "INSERT INTO video_playback_profiles(ticket,profile) VALUES(?,?)",
                    params![
                        digest(secret.as_bytes()),
                        if profile.encodes() {
                            "h264".into()
                        } else {
                            profile.name()
                        }
                    ],
                )?;
            }
            if let video_remux::Profile::Picture(slot) = profile {
                crate::media_settings::require_subtitles(&tx)?;
                tx.execute(
                    "INSERT INTO video_picture_tickets(ticket,stream) VALUES(?,?)",
                    params![digest(secret.as_bytes()), slot],
                )?;
            }
            if matches!(profile,video_remux::Profile::Ass(_) | video_remux::Profile::AssFile(_)) {
                let track=picture.as_deref().ok_or_else(||Error::bad("缺少 ASS 字幕"))?;
                if matches!(profile,video_remux::Profile::Ass(_)) {crate::media_settings::require_subtitles(&tx)?;}
                else {crate::video_subtitle::file_script(&tx,&root,&id,track)?;}
                tx.execute("INSERT INTO video_ass_tickets(ticket,track) VALUES(?,?)",params![digest(secret.as_bytes()),track])?;
            }
            if let Some(slot) = variant {
                tx.execute(
                    "INSERT INTO video_audio_tickets(ticket,stream) VALUES(?,?)",
                    params![digest(secret.as_bytes()), slot],
                )?;
            }
            tx.commit()?;
            Ok(Json(json!({
                "src": format!("/api/v1/play/video/{secret}"),
                "mode": mode,
                "picture": picture.filter(|_|picture_label.is_some()),
                "pictureLabel": picture_label,
                "styled": matches!(profile, video_remux::Profile::Ass(_) | video_remux::Profile::AssFile(_)),
                "progress": progress,
                "audio": {"selected": selected, "revision": revision, "tracks": tracks}
            })))
        })
        .await
}
