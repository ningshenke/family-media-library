use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
    matroska_tracks::AudioTrack,
    video, video_remux, video_stream,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct Update {
    track: Option<u8>,
    revision: i64,
}

pub async fn choose(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(update): Json<Update>,
) -> Result<Json<Value>> {
    grant(store, id, session(&headers)?, Some(update)).await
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
) -> Result<Json<Value>> {
    let root = store.videos.clone();
    let lookup = id.clone();
    let lookup_key = key.clone();
    let (source, previous) = store
        .work(move |db| {
            let uid = user(db, &lookup_key)?.id;
            video::available(db, &lookup)?;
            let mime: String =
                db.query_row("SELECT mime FROM videos WHERE id=?", [&lookup], |r| {
                    r.get(0)
                })?;
            let source = if mime == video_remux::MIME {
                Some(video_stream::original(db, &root, &lookup)?)
            } else {
                None
            };
            Ok((source, choice(db, uid, &lookup)?))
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
    if let Some(original) = &source {
        tracks = store.matroska_tracks.directory(&id, original).await?.audio;
        variant = rendition(&tracks, selected)?;
        store.video_remux.prepare(&id, original, variant).await?;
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
                if converted {
                    "audio-transcode"
                } else {
                    "remux"
                }
            } else {
                "direct"
            };
            let progress = video::progress(&tx, uid, &id)?;
            let secret = video::ticket(&tx, &key, &id)?;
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
