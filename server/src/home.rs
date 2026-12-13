use crate::{
    auth::{session, user},
    db::{Result, Store},
    watch_history,
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

pub async fn resume(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let music = store.music.is_some();
    let books = store.audiobooks.is_some();
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            let videos = watch_history::resume(&tx, uid)?;
            let mut audio = Vec::new();
            if music {
                audio.extend(listening(&tx, uid, true)?);
            }
            if books {
                audio.extend(listening(&tx, uid, false)?);
            }
            tx.commit()?;
            Ok(Json(json!({"videos":videos,"audio":audio})))
        })
        .await
}

// Queue playback mirrors its current position into the album record. Reopen
// the original list only when that exact position is still part of the queue.
// For a finished audiobook chapter use the same successor as /listen.
fn listening(db: &Connection, uid: i64, music: bool) -> Result<Vec<Value>> {
    let mut query = db.prepare(
        "WITH recent AS (
            SELECT p.book,p.position_ms,p.duration_ms,p.updated_at,
                CASE WHEN p.position_ms<p.duration_ms THEN p.chapter
                    WHEN NOT ?2 THEN (
                        SELECT n.id FROM audio_chapters n
                        WHERE n.book=c.book AND n.available AND (n.ordinal,n.id)>(c.ordinal,c.id)
                        ORDER BY n.ordinal,n.id LIMIT 1
                    ) END AS target,
                CASE WHEN ?2 AND q.chapter=p.chapter AND q.position_ms=p.position_ms
                    AND q.duration_ms=p.duration_ms THEN EXISTS(
                        SELECT 1 FROM music_lists l,json_each(l.tracks) j
                        WHERE l.owner=p.user_id AND l.id='queue' AND j.value=q.chapter
                    ) ELSE 0 END AS queued
            FROM audio_progress p JOIN audio_chapters c ON c.id=p.chapter AND c.book=p.book
            LEFT JOIN queue_positions q ON q.owner=p.user_id
            WHERE p.user_id=?1 AND c.is_music=?2 AND c.available AND p.position_ms>0
        )
        SELECT r.book,d.title,d.artist,d.album,r.position_ms,r.duration_ms,r.queued
        FROM recent r JOIN audio_display d ON d.id=r.target AND d.book=r.book
        WHERE d.available AND NOT EXISTS(
            SELECT 1 FROM archived_media a
            WHERE a.item=d.id AND a.kind=CASE WHEN ?2 THEN 'music' ELSE 'audiobooks' END)
        ORDER BY r.updated_at DESC,r.queued DESC,r.book LIMIT ?3",
    )?;
    let rows = query.query_map(params![uid, music, if music { 1 } else { 2 }], |row| {
        let position: i64 = row.get(4)?;
        let duration: i64 = row.get(5)?;
        let next = position == duration;
        Ok(json!({
            "id":row.get::<_,String>(0)?,
            "title":row.get::<_,String>(1)?,
            "artist":row.get::<_,String>(2)?,
            "album":row.get::<_,String>(3)?,
            "positionMs":if next { 0 } else { position },
            "durationMs":if next { 0 } else { duration },
            "queue":row.get::<_,bool>(6)?,
            "music":music
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
