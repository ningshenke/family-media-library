use crate::{
    auth::{digest, session, token, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    position_ms: i64,
    duration_ms: i64,
    revision: i64,
    updated_at: Option<i64>,
}

impl Progress {
    fn row(row: &Row<'_>, index: usize) -> rusqlite::Result<Self> {
        Ok(Self {
            position_ms: row.get::<_, Option<i64>>(index)?.unwrap_or(0),
            duration_ms: row.get::<_, Option<i64>>(index + 1)?.unwrap_or(0),
            revision: row.get::<_, Option<i64>>(index + 2)?.unwrap_or(0),
            updated_at: row.get(index + 3)?,
        })
    }
}

pub(crate) fn progress(db: &Connection, uid: i64, video: &str) -> Result<Progress> {
    let saved = db
        .query_row(
            "SELECT position_ms,duration_ms,revision,updated_at FROM video_progress
         WHERE user_id=? AND video=?",
            params![uid, video],
            |row| Progress::row(row, 0),
        )
        .optional()?;
    Ok(saved.unwrap_or_default())
}

pub(crate) fn available(db: &Connection, video: &str) -> Result<()> {
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM video_files WHERE video=?)",
        [video],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(Error(
            StatusCode::NOT_FOUND,
            "视频文件不在当前目录索引中".into(),
        ));
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Video {
    id: String,
    #[serde(rename = "libraryOrder")]
    library_order: i64,
    // Timestamps are only precise to a second. Use the viewer's existing
    // history sequence for rapid episode changes and resumed editions.
    #[serde(rename = "watchOrder")]
    watch_order: i64,
    title: String,
    mime: String,
    size: i64,
    available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    edition: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    order: Option<u32>,
    year: Option<u16>,
    genre: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    series: Option<SeriesEpisode>,
    favorite: bool,
    #[serde(rename = "originalPath", skip_serializing_if = "Option::is_none")]
    original_path: Option<String>,
    #[serde(rename = "versionGroup", skip_serializing_if = "Option::is_none")]
    version_group: Option<VersionGroup>,
    progress: Progress,
}

#[derive(Serialize)]
struct VersionGroup {
    id: String,
    title: String,
    revision: i64,
    label: String,
    position: i64,
}

#[derive(Serialize)]
struct SeriesEpisode {
    favorite: bool,
    id: String,
    title: String,
    season: u16,
    #[serde(rename = "seasonName", skip_serializing_if = "Option::is_none")]
    season_name: Option<String>,
    episode: u16,
    #[serde(rename = "fileTitle")]
    file_title: String,
    folder: String,
}

#[derive(Deserialize, Default)]
pub struct Filter {
    id: Option<String>,
    series: Option<String>,
    group: Option<String>,
}
pub async fn list(
    State(store): State<Store>,
    headers: HeaderMap,
    axum::extract::Query(filter): axum::extract::Query<Filter>,
) -> Result<Json<Vec<Video>>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let actor = user(db, &key)?;
        crate::file_organizer::browse(db, actor.id)?;
        let mut query = db.prepare(
            "SELECT v.id,v.title,v.mime,v.size,EXISTS(SELECT 1 FROM video_files f WHERE f.video=v.id),
                    p.position_ms,p.duration_ms,p.revision,p.updated_at,v.year,v.genre,v.series_key,v.series,v.season,v.episode,v.file_title,v.folder,v.season_name,v.edition,v.sort_order,
                    v.group_id,v.group_title,v.group_revision,v.label,v.position,
                    fav.video IS NOT NULL,sf.series IS NOT NULL,
                    CASE WHEN ?5 THEN (SELECT min(path) FROM video_files WHERE video=v.id) END,
                    (SELECT rowid FROM videos WHERE id=v.id),coalesce(h.sequence,0)
             FROM video_editions v LEFT JOIN video_progress p ON p.video=v.id AND p.user_id=?1
             LEFT JOIN watch_history h ON h.user_id=?1 AND h.video=v.id
             LEFT JOIN video_favorites fav ON fav.video=v.id AND fav.user_id=?1
             LEFT JOIN video_series_favorites sf ON sf.series=v.series_key AND sf.user_id=?1
             WHERE (EXISTS(SELECT 1 FROM video_files f WHERE f.video=v.id) OR p.user_id IS NOT NULL OR fav.video IS NOT NULL OR v.group_id IS NOT NULL OR sf.series IS NOT NULL)
             AND (?4 IS NOT NULL OR NOT EXISTS(SELECT 1 FROM archived_media a WHERE a.kind='videos' AND a.item=v.id))
             AND (?2 IS NULL OR v.id=?2) AND (?3 IS NULL OR (v.series_key=?3 AND v.group_id IS NULL)) AND (?4 IS NULL OR v.group_id=?4)
             ORDER BY v.sort_order IS NULL,v.sort_order,v.title,v.id"
        )?;
        let rows = query.query_map(params![actor.id,filter.id,filter.series,filter.group,actor.admin], |row| {
            let group_id:Option<String>=row.get(20)?;
            let version_group=group_id.map(|id|Ok::<_,rusqlite::Error>(VersionGroup{id,title:row.get(21)?,revision:row.get(22)?,label:row.get(23)?,position:row.get(24)?})).transpose()?;
            let series=match row.get::<_,Option<String>>(11)?.filter(|_|version_group.is_none()) {
                Some(id)=>Some(SeriesEpisode{favorite:row.get(26)?,id,title:row.get(12)?,season:row.get(13)?,episode:row.get(14)?,file_title:row.get(15)?,folder:row.get(16)?,season_name:row.get(17)?}),
                None=>None,
            };
            Ok(Video {
                library_order: row.get(28)?, watch_order: row.get(29)?,
                series, version_group, favorite:row.get(25)?, original_path:row.get(27)?, edition: row.get(18)?, order: row.get(19)?,
                id: row.get(0)?, title: row.get(1)?, mime: row.get(2)?, size: row.get(3)?,
                available: row.get(4)?, year: row.get(9)?, genre: row.get(10)?, progress: Progress::row(row, 5)?,
            })
        })?;
        Ok(Json(rows.collect::<rusqlite::Result<Vec<_>>>()?))
    }).await
}

pub(crate) fn ticket(db: &Connection, key: &str, video: &str) -> Result<String> {
    let secret = token();
    db.execute("DELETE FROM video_tickets WHERE expires<=unixepoch()", [])?;
    db.execute("DELETE FROM video_tickets WHERE digest IN (SELECT digest FROM video_tickets WHERE session_digest=? ORDER BY rowid DESC LIMIT -1 OFFSET 31)",[key])?;
    db.execute(
        "INSERT INTO video_tickets VALUES(?,?,?,unixepoch()+28800)",
        params![digest(secret.as_bytes()), key, video],
    )?;
    Ok(secret)
}
pub async fn play(
    State(store): State<Store>,
    Path(video): Path<String>,
    headers: HeaderMap,
    axum::extract::Query(playback): axum::extract::Query<crate::video_audio::Playback>,
) -> Result<Json<Value>> {
    crate::video_audio::grant(store, video, session(&headers)?, None, playback).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    position_ms: i64,
    duration_ms: i64,
    revision: i64,
}

pub async fn save(
    State(store): State<Store>,
    Path(video): Path<String>,
    headers: HeaderMap,
    Json(update): Json<Update>,
) -> Result<Json<Progress>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            available(&tx, &video)?;
            if !(1..=9_007_199_254_740_991).contains(&update.duration_ms)
                || !(0..=update.duration_ms).contains(&update.position_ms)
            {
                return Err(Error::bad("观看位置须在视频时长内"));
            }
            let previous = progress(&tx, uid, &video)?;
            if previous.revision != update.revision {
                return Err(Error::conflict(
                    "其他客户端已更新观看位置，请重新打开视频后继续",
                ));
            }
            tx.execute(
            "INSERT INTO video_progress(user_id,video,position_ms,duration_ms,revision,updated_at)
             VALUES(?,?,?,?,1,unixepoch()) ON CONFLICT(user_id,video) DO UPDATE SET
             position_ms=excluded.position_ms,duration_ms=excluded.duration_ms,
             revision=revision+1,updated_at=excluded.updated_at",
            params![uid, video, update.position_ms, update.duration_ms],
        )?;
            crate::watch_history::record(&tx, uid, &video)?;
            let saved = progress(&tx, uid, &video)?;
            tx.commit()?;
            Ok(Json(saved))
        })
        .await
}
