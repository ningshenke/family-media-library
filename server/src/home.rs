use crate::{
    auth::{session, user},
    db::{Result, Store},
    watch_history,
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

#[derive(serde::Deserialize, Default)]
#[serde(default)]
pub struct ResumeOptions {
    extended: bool,
    works: bool,
}

pub async fn resume(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(options): Query<ResumeOptions>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let music = store.music.is_some();
    let books = store.audiobooks.is_some();
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            // The compact response is also used by installed clients and the music page.
            let videos = watch_history::resume(&tx, uid, if options.extended { 24 } else { 4 })?;
            let mut audio = Vec::new();
            if music {
                audio.extend(listening(
                    &tx,
                    uid,
                    true,
                    if options.extended { 12 } else { 1 },
                )?);
            }
            if books {
                audio.extend(listening(
                    &tx,
                    uid,
                    false,
                    if options.extended { 12 } else { 2 },
                )?);
            }
            let mut result = json!({"videos":videos,"audio":audio});
            if options.extended {
                if options.works {
                    result["videoWorks"] = Value::Array(watch_history::works(&tx, uid)?);
                }
                // A foregrounded home can notice a newer chapter on a second device
                // without reloading all book metadata on every window switch.
                let latest: i64 = tx.query_row(
                    "SELECT coalesce(max(max(p.updated_at,coalesce(o.opened_at,0))),0)
                     FROM progress p LEFT JOIN book_last_opened o
                       ON o.user_id=p.user_id AND o.book=p.book
                     WHERE p.user_id=?1 AND EXISTS (
                       SELECT 1 FROM book_access WHERE book=p.book AND owner IN (0,?1))",
                    [uid],
                    |r| r.get(0),
                )?;
                result["lastReadAt"] = json!(latest);
            }
            tx.commit()?;
            Ok(Json(result))
        })
        .await
}

// Queue playback mirrors its current position into the album record. Reopen
// the original list only when that exact position is still part of the queue.
// For a finished audiobook chapter use the same successor as /listen.
fn listening(db: &Connection, uid: i64, music: bool, limit: i64) -> Result<Vec<Value>> {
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
        SELECT r.book,d.title,d.artist,d.album,r.position_ms,r.duration_ms,r.queued,r.updated_at
        FROM recent r JOIN audio_display d ON d.id=r.target AND d.book=r.book
        WHERE d.available AND NOT EXISTS(
            SELECT 1 FROM archived_media a
            WHERE a.item=d.id AND a.kind=CASE WHEN ?2 THEN 'music' ELSE 'audiobooks' END)
        ORDER BY r.updated_at DESC,r.queued DESC,r.book LIMIT ?3",
    )?;
    let rows = query.query_map(params![uid, music, limit], |row| {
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
            "updatedAt":row.get::<_,i64>(7)?,
            "music":music
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

// The three catalogues have independent insertion sequences, not a shared
// imported-at clock. Rank each separately, grouping *before* limiting. The
// reading client already has the member's visible books and comic groups.
pub async fn arrivals(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let music = store.music.is_some();
    let books = store.audiobooks.is_some();
    store
        .work(move |db| {
            let tx = db.transaction()?;
            user(&tx, &key)?;
            let films = latest_films(&tx)?;
            let albums = if music {
                latest_audio(&tx, true)?
            } else {
                vec![]
            };
            let narration = if books {
                latest_audio(&tx, false)?
            } else {
                vec![]
            };
            tx.commit()?;
            Ok(Json(
                json!({"videos":films,"music":albums,"audioBooks":narration}),
            ))
        })
        .await
}

fn latest_films(db: &Connection) -> Result<Vec<Value>> {
    // SQLite takes the bare columns from the one row with the maximum
    // insertion order. A rowid is unique so the poster choice is unambiguous.
    let mut query = db.prepare(
        "SELECT v.id,coalesce(v.group_title,v.series,v.title),v.group_id,
                CASE WHEN v.group_id IS NULL THEN v.series_key END,count(*),max(f.rowid),
                count(DISTINCT coalesce(v.season_name,v.season)),
                count(DISTINCT json_array(coalesce(v.season_name,v.season),v.episode))
         FROM videos f JOIN video_editions v ON v.id=f.id
         WHERE EXISTS(SELECT 1 FROM video_files p WHERE p.video=f.id)
           AND NOT EXISTS(SELECT 1 FROM archived_media a WHERE a.kind='videos' AND a.item=f.id)
         GROUP BY coalesce('g:'||v.group_id,'s:'||v.series_key,'v:'||v.id)
         ORDER BY max(f.rowid) DESC LIMIT 12",
    )?;
    let rows = query.query_map([], |row| {
        Ok(json!({
            "id":row.get::<_,String>(0)?,
            "title":row.get::<_,String>(1)?,
            "group":row.get::<_,Option<String>>(2)?,
            "series":row.get::<_,Option<String>>(3)?,
            "count":row.get::<_,i64>(4)?,
            "seasons":row.get::<_,i64>(6)?,
            "episodes":row.get::<_,i64>(7)?
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn latest_audio(db: &Connection, music: bool) -> Result<Vec<Value>> {
    let mut query = db.prepare(
        "SELECT b.id,b.title,count(*)
         FROM audio_chapters c JOIN audio_books b ON c.book=b.id
         WHERE c.is_music=?1 AND c.available AND NOT EXISTS(
             SELECT 1 FROM archived_media a
             WHERE a.kind=CASE WHEN ?1 THEN 'music' ELSE 'audiobooks' END AND a.item=c.id)
         GROUP BY b.id ORDER BY max(c.rowid) DESC LIMIT 12",
    )?;
    let rows = query.query_map([music], |row| {
        Ok(json!({
            "id":row.get::<_,String>(0)?,
            "title":row.get::<_,String>(1)?,
            "count":row.get::<_,i64>(2)?
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
