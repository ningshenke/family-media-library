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
            .min_by_key(|t| (t.transcode, !t.default))
            .map(|t| Some(t.index))
            .ok_or_else(|| {
                Error(
                    StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    "此 MKV 尚无可播放的音频编码".into(),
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
    let (source, previous) = store
        .work(move |db| {
            let uid = user(db, &lookup_key)?.id;
            video::available(db, &lookup)?;
            let mime: String =
                db.query_row("SELECT mime FROM videos WHERE id=?", [&lookup], |r| {
                    r.get(0)
                })?;
            let previous = choice(db, uid, &lookup)?;
            let source = if mime == video_remux::MIME || requested || previous.0.is_some() {
                Some(video_stream::original(db, &root, &lookup)?)
            } else {
                None
            };
            Ok((source, previous))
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
    if let Some(original) = &source {
        let directory = store.matroska_tracks.directory(&id, original).await?;
        profile = if original.mime == video_remux::MIME {
            playback.profile(directory.video_codec.as_deref())
        } else {
            video_remux::Profile::H264
        };
        tracks = directory.audio;
        variant = rendition(&tracks, selected)?;
        if profile == video_remux::Profile::H264 && variant.is_none() {
            variant = tracks
                .iter()
                .filter(|t| t.playable)
                .min_by_key(|t| !t.default)
                .map(|t| t.index);
        }
        store
            .video_remux
            .prepare(&id, original, variant, profile)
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
                if profile == video_remux::Profile::H264 {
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
                    params![digest(secret.as_bytes()), profile.name()],
                )?;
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
                "progress": progress,
                "audio": {"selected": selected, "revision": revision, "tracks": tracks}
            })))
        })
        .await
}
