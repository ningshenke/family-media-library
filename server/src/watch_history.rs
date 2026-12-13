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
}

pub async fn list(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| history_page(db, user(db, &key)?.id, page, None))
        .await
}

pub(crate) fn resume(db: &Connection, uid: i64, limit: usize) -> Result<Value> {
    let page = Page {
        before: None,
        unfinished: true,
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
        "SELECT h.video,h.sequence,p.position_ms,p.duration_ms,v.title,v.mime,
                    EXISTS(SELECT 1 FROM video_files f WHERE f.video=h.video),
                    v.series_key,v.series,v.season,v.episode,v.file_title,v.folder,v.season_name,v.edition,p.updated_at
             FROM watch_history h JOIN video_progress p ON p.user_id=h.user_id AND p.video=h.video
             JOIN video_catalog v ON v.id=h.video WHERE h.user_id=?1 AND h.sequence < ?2
               AND (NOT ?3 OR (p.position_ms>0 AND p.position_ms<p.duration_ms))
               AND (NOT ?5 OR (EXISTS(SELECT 1 FROM video_files f WHERE f.video=h.video)
                    AND NOT EXISTS(SELECT 1 FROM archived_media a WHERE a.kind='videos' AND a.item=h.video)))
             ORDER BY h.sequence DESC LIMIT ?4",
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
        let video: String = row.get(0)?;
        let local: Option<String> = row.get(4)?;
        let mut data =
            json!({"id":video,"positionMs":row.get::<_,i64>(2)?,"durationMs":row.get::<_,i64>(3)?});
        if let Some(title) = local {
            if let Some(group) = row.get::<_, Option<String>>(7)? {
                data["series"] = json!({"id":group,"title":row.get::<_,String>(8)?,
                    "season":row.get::<_,u16>(9)?,"episode":row.get::<_,u16>(10)?,"fileTitle":row.get::<_,String>(11)?,"folder":row.get::<_,String>(12)?});
                if let Some(name) = row.get::<_, Option<String>>(13)? {
                    data["series"]["seasonName"] = json!(name);
                }
            }
            if available_only {
                data["updatedAt"] = json!(row.get::<_, i64>(15)?);
            }
            data["title"] = json!(title);
            if let Some(edition) = row.get::<_, Option<String>>(14)? {
                data["edition"] = json!(edition);
            }
            data["mime"] = json!(row.get::<_, String>(5)?);
            data["available"] = json!(row.get::<_, bool>(6)?);
        }
        items.push(data);
        cursor = Some(row.get::<_, i64>(1)?);
    }
    let next = cursor.filter(|_| more && !page.unfinished);
    Ok(Json(json!({"items":items,"next":next})))
}
