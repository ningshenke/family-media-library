use crate::{
    auth::{session, user},
    db::{Result, Store},
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn record(db: &Connection, uid: i64, video: &str) -> Result<()> {
    db.execute(
        "INSERT INTO watch_history(user_id,video,sequence)
        SELECT ?1,?2,coalesce(max(sequence),0)+1 FROM watch_history WHERE user_id=?1
        ON CONFLICT(user_id,video) DO UPDATE SET sequence=excluded.sequence",
        params![uid, video],
    )?;
    Ok(())
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Page {
    before: Option<i64>,
    unfinished: bool,
    works: bool,
}

pub async fn list(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            crate::file_organizer::browse(&tx, uid)?;
            let include_works = page.works && page.before.is_none() && !page.unfinished;
            let Json(mut result) = history_page(&tx, uid, page, None)?;
            // Only the first page needs the independent, per-work resume list.
            // Share a snapshot so a concurrent progress update cannot split the two views.
            if include_works {
                result["videoWorks"] = Value::Array(works(&tx, uid)?);
            }
            Ok(Json(result))
        })
        .await
}

pub(crate) fn resume(db: &Connection, uid: i64, limit: usize) -> Result<Value> {
    let page = Page {
        before: None,
        unfinished: true,
        works: true,
    };
    let Json(mut data) = history_page(db, uid, page, Some(limit))?;
    Ok(data["items"].take())
}

fn history_page(
    db: &Connection,
    uid: i64,
    page: Page,
    home_limit: Option<usize>,
) -> Result<Json<Value>> {
    let available_only = home_limit.is_some();
    let limit = home_limit.unwrap_or(if page.unfinished { 4 } else { 12 });
    let mut query = db.prepare(
        &format!("{HISTORY} WHERE h.user_id=?1 AND h.sequence < ?2
               AND (NOT ?3 OR (p.position_ms>0 AND p.position_ms<p.duration_ms))
               AND (NOT ?5 OR (EXISTS(SELECT 1 FROM video_files f WHERE f.video=h.video)
                    AND NOT EXISTS(SELECT 1 FROM archived_media a WHERE a.kind='videos' AND a.item=h.video)))
             ORDER BY h.sequence DESC LIMIT ?4"),
    )?;
    let mut rows = query.query(params![
        uid,
        page.before.unwrap_or(i64::MAX),
        page.unfinished,
        limit as i64 + 1,
        available_only
    ])?;
    let mut items = Vec::new();
    let mut cursor = None;
    let mut more = false;
    while let Some(row) = rows.next()? {
        if items.len() == limit {
            more = true;
            break;
        }
        let data = history_item(row, page.works)?;
        items.push(data);
        cursor = Some(row.get::<_, i64>(1)?);
    }
    let next = cursor.filter(|_| more && !page.unfinished);
    Ok(Json(json!({"items":items,"next":next})))
}

const HISTORY: &str = "SELECT h.video,h.sequence,p.position_ms,p.duration_ms,v.title,v.mime,
                    EXISTS(SELECT 1 FROM video_files f WHERE f.video=h.video),
                    v.series_key,v.series,v.season,v.episode,v.file_title,v.folder,v.season_name,v.edition,p.updated_at,v.group_id,v.group_title,v.label,
                    coalesce(t.saved_ms,p.updated_at*1000)
             FROM watch_history h JOIN video_progress p ON p.user_id=h.user_id AND p.video=h.video
             JOIN video_editions v ON v.id=h.video
             LEFT JOIN video_resume_time t ON t.user_id=p.user_id AND t.video=p.video AND t.saved_ms/1000=p.updated_at";

fn history_item(row: &rusqlite::Row<'_>, work_details: bool) -> Result<Value> {
    let video: String = row.get(0)?;
    let local: Option<String> = row.get(4)?;
    let mut data =
        json!({"id":video,"positionMs":row.get::<_,i64>(2)?,"durationMs":row.get::<_,i64>(3)?});
    if let Some(title) = local {
        if let Some(group) = row.get::<_, Option<String>>(16)?.filter(|_| work_details) {
            data["versionGroup"] = json!({"id":group,"title":row.get::<_,String>(17)?,"label":row.get::<_,String>(18)?});
        } else if let Some(group) = row.get::<_, Option<String>>(7)? {
            data["series"] = json!({"id":group,"title":row.get::<_,String>(8)?,
                    "season":row.get::<_,u16>(9)?,"episode":row.get::<_,u16>(10)?,"fileTitle":row.get::<_,String>(11)?,"folder":row.get::<_,String>(12)?});
            if let Some(name) = row.get::<_, Option<String>>(13)? {
                data["series"]["seasonName"] = json!(name);
            }
        }
        if work_details {
            data["updatedAt"] = json!(row.get::<_, i64>(15)?);
            data["updatedAtMs"] = json!(row.get::<_, i64>(19)?);
        }
        data["title"] = json!(title);
        if let Some(edition) = row.get::<_, Option<String>>(14)? {
            data["edition"] = json!(edition);
        }
        data["mime"] = json!(row.get::<_, String>(5)?);
        data["available"] = json!(row.get::<_, bool>(6)?);
    }
    Ok(data)
}

// Preserve per-file records for the history dialog. Pick the latest available
// file per work before testing for completion or applying the home card limit.
pub(crate) fn works(db: &Connection, uid: i64) -> Result<Vec<Value>> {
    home_works(db, uid, Default::default())
}

// Keep the regular twelve slots available. Requested older works, including
// hidden ones needed for restoration, retain their most recent episode.
pub(crate) fn home_works(
    db: &Connection,
    uid: i64,
    mut tracked: std::collections::HashSet<&str>,
) -> Result<Vec<Value>> {
    let mut regular = 0;
    let mut query = db.prepare(&format!(
        "{HISTORY} WHERE h.user_id=?1
           AND (v.series_key IS NOT NULL OR v.group_id IS NOT NULL OR (p.position_ms>0 AND p.position_ms<p.duration_ms))
           AND EXISTS(SELECT 1 FROM video_files f WHERE f.video=h.video)
           AND NOT EXISTS(SELECT 1 FROM archived_media a WHERE a.kind='videos' AND a.item=h.video)
         ORDER BY h.sequence DESC"
    ))?;
    // Only the first distinct episode in each possible season can be next.
    // Retain its variants so the player can use its usual locale-aware order
    // for named seasons and file titles, including e.g. part 2 and part 10.
    let mut next = db.prepare(
        "WITH choices AS (
             SELECT v.id,v.season,v.season_name,v.episode,v.file_title,v.edition,v.mime,
                    coalesce(p.position_ms,0) AS pos,coalesce(p.duration_ms,0) AS duration,
                    dense_rank() OVER(PARTITION BY v.season,v.season_name ORDER BY v.episode) AS slot
             FROM video_editions v LEFT JOIN video_progress p ON p.user_id=?1 AND p.video=v.id
             WHERE v.series_key=?2 AND v.group_id IS NULL
               AND ((v.season_name IS ?4 AND v.season=?3 AND v.episode>?5)
                 OR (?4 IS NULL AND v.season_name IS NULL AND v.season>?3)
                 OR (v.season_name IS NOT NULL AND v.season_name IS NOT ?4))
               AND EXISTS(SELECT 1 FROM video_files f WHERE f.video=v.id)
               AND NOT EXISTS(SELECT 1 FROM archived_media a WHERE a.kind='videos' AND a.item=v.id)
         ) SELECT id,season,season_name,episode,file_title,edition,mime,pos,duration FROM choices WHERE slot=1")?;
    let mut rows = query.query([uid])?;
    let mut seen = std::collections::HashSet::new();
    let mut works = Vec::new();
    while let Some(row) = rows.next()? {
        let group: Option<String> = row.get(16)?;
        let series: Option<String> = row.get(7)?;
        let key = match (&group, &series) {
            (Some(id), _) => format!("film/{id}"),
            (_, Some(id)) => format!("series/{id}"),
            _ => format!("file/{}", row.get::<_, String>(0)?),
        };
        if regular >= 12 && tracked.is_empty() {
            break;
        }
        let wanted = tracked.remove(key.as_str());
        if (!wanted && regular >= 12) || !seen.insert(key) || row.get::<_, i64>(2)? == 0 {
            continue;
        }
        let mut item = history_item(row, true)?;
        if row.get::<_, i64>(2)? == row.get::<_, i64>(3)? {
            let Some(id) = series.filter(|_| group.is_none()) else {
                continue;
            };
            let title: String = row.get(8)?;
            let season: i64 = row.get(9)?;
            let name: Option<String> = row.get(13)?;
            let episode: i64 = row.get(10)?;
            let choices = next.query_map(params![uid,id,season,name,episode], |r| {
                Ok(json!({"id":r.get::<_,String>(0)?,"title":title,"available":true,
                    "series":{"id":id,"title":title,"season":r.get::<_,i64>(1)?,
                              "seasonName":r.get::<_,Option<String>>(2)?,"episode":r.get::<_,i64>(3)?,
                              "fileTitle":r.get::<_,String>(4)?},
                    "edition":r.get::<_,Option<String>>(5)?,"mime":r.get::<_,String>(6)?,
                    "positionMs":r.get::<_,i64>(7)?,"durationMs":r.get::<_,i64>(8)?
                }))
            })?.collect::<rusqlite::Result<Vec<_>>>()?;
            if choices.is_empty() {
                continue;
            }
            item["following"] = Value::Array(choices);
        }
        works.push(item);
        if !wanted {
            regular += 1;
        }
    }
    Ok(works)
}
