use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use rusqlite::{OptionalExtension, Row, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct Filter {
    kind: String,
    id: Option<String>,
    #[serde(default)]
    q: String,
    #[serde(default)]
    offset: u32,
}

// Editions of the same film are alternatives, never consecutive episodes.
const EPISODE: &str = "CASE WHEN v.group_id IS NULL THEN v.series_key END,
    v.series,v.season,v.season_name,v.episode,v.file_title";

fn episode(row: &Row<'_>, at: usize) -> rusqlite::Result<Value> {
    let Some(series) = row.get::<_, Option<String>>(at)? else {
        return Ok(Value::Null);
    };
    Ok(json!({"id":series,"title":row.get::<_,String>(at+1)?,
        "season":row.get::<_,u16>(at+2)?,"seasonName":row.get::<_,Option<String>>(at+3)?,
        "episode":row.get::<_,u16>(at+4)?,"fileTitle":row.get::<_,String>(at+5)?}))
}

pub async fn catalog(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move|db|{
        let tx=db.transaction()?;
        let actor=user(&tx,&key)?;
        let uid=actor.id;
        if filter.q.chars().count()>160 {return Err(Error::bad("请输入较短的搜索词"))}
        if filter.kind=="nas" {
            return crate::openlist::offline::catalog(&tx,uid,actor.admin,filter.q.trim(),filter.id.as_deref(),filter.offset);
        }
        // Apply the same personal filters as the main library before LIMIT.
        // Existing copies use an exact ID to sync progress or move between servers.
        if filter.id.is_none() || !filter.q.trim().is_empty() {
            crate::file_organizer::browse(&tx, uid)?;
        }
        let query=match filter.kind.as_str(){
            "video"=>format!("SELECT v.id,v.title,coalesce(v.group_title,v.series,''),v.id,v.mime,
                coalesce(v.label,''),p.revision,p.position_ms,p.duration_ms,v.id,0,p.updated_at,{EPISODE}
                FROM video_editions v LEFT JOIN video_progress p ON p.user_id=?1 AND p.video=v.id
                WHERE EXISTS(SELECT 1 FROM video_files f WHERE f.video=v.id)
                  AND (?2 IS NULL OR v.id=?2) AND instr(lower(v.title||' '||coalesce(v.group_title,'')||' '||coalesce(v.label,'')||' '||coalesce(v.series,'')),lower(?3))>0
                ORDER BY coalesce(v.group_title,v.series,v.title),v.season,v.episode,v.position,v.title,v.id LIMIT 41 OFFSET ?4"),
            "music"|"audiobook"=>"SELECT c.id,c.title,c.album,c.book,c.mime,c.artist,
                p.revision,p.position_ms,p.duration_ms,p.chapter,c.ordinal,p.updated_at
                FROM audio_display c JOIN audio_books b ON b.id=c.book
                LEFT JOIN audio_progress p ON p.user_id=?1 AND p.book=c.book
                WHERE c.available AND c.is_music=?5 AND (?2 IS NULL OR c.id=?2)
                  AND instr(lower(b.title||' '||c.title||' '||c.album||' '||c.artist||' '||c.date),lower(?3))>0
                ORDER BY b.title,b.id,c.ordinal,c.id LIMIT 41 OFFSET ?4".to_owned(),
            _=>return Err(Error::bad("请选择影片、音乐或有声书")),
        };
        let mut stmt=tx.prepare(&query)?;
        let common=params![uid,filter.id,filter.q.trim(),filter.offset];
        let audio=params![uid,filter.id,filter.q.trim(),filter.offset,filter.kind=="music"];
        let mut rows=stmt.query(if filter.kind=="video"{common}else{audio})?;
        let mut items=Vec::new();
        while let Some(r)=rows.next()?{
            items.push(json!({"id":r.get::<_,String>(0)?,"kind":filter.kind,"title":r.get::<_,String>(1)?,
                "collection":r.get::<_,String>(2)?,"work":r.get::<_,String>(3)?,"mime":r.get::<_,String>(4)?,"detail":r.get::<_,String>(5)?,
                "series":if filter.kind=="video"{episode(r,12)?}else{Value::Null},
                "ordinal":r.get::<_,i64>(10)?,"progress":{"updatedAt":r.get::<_,Option<i64>>(11)?,"revision":r.get::<_,Option<i64>>(6)?.unwrap_or(0),"positionMs":r.get::<_,Option<i64>>(7)?.unwrap_or(0),
                "durationMs":r.get::<_,Option<i64>>(8)?.unwrap_or(0),"chapter":r.get::<_,Option<String>>(9)?}}));
        }
        let more=items.len()>40;
        items.truncate(40);
        Ok(Json(json!({"items":items,"next":more.then(||filter.offset.saturating_add(40))})))
    }).await
}

#[derive(Deserialize)]
pub struct Target {
    kind: String,
    work: String,
    library: Option<String>,
}

pub async fn positions(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(works): Json<Vec<Target>>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            if works.len() > 100 {
                return Err(Error::bad("每次最多查询 100 个作品"));
            }
            let mut rows = Vec::new();
            let mut series = tx.prepare(&format!(
                "SELECT {EPISODE} FROM video_editions v WHERE v.id=?"
            ))?;
            for w in works {
                if let Some(lib) = &w.library {
                    let key_out = format!("nas/{}", w.work);
                    rows.push(
                        match crate::openlist::offline::read_position(&tx, &key, lib, &w.work) {
                            Ok((progress, meta)) => {
                                json!({"key":key_out,"progress":progress,"meta":meta})
                            }
                            Err(Error(status, _))
                                if status == axum::http::StatusCode::NOT_FOUND =>
                            {
                                json!({"key":key_out,"unavailable":true})
                            }
                            Err(err) => return Err(err),
                        },
                    );
                    continue;
                }
                let progress = match w.kind.as_str() {
                    "video" => {
                        let mut point =
                            serde_json::to_value(crate::video::progress(&tx, uid, &w.work)?)
                                .map_err(Error::internal)?;
                        point["chapter"] = json!(w.work);
                        point
                    }
                    "music" | "audiobook" => crate::audiobooks::progress(&tx, uid, &w.work)?,
                    _ => return Err(Error::bad("媒体种类无效")),
                };
                let mut entry = json!({"key":format!("{}/{}",w.kind,w.work),"progress":progress});
                if w.kind == "video"
                    && let Some(info) = series
                        .query_row([&w.work], |row| episode(row, 0))
                        .optional()?
                {
                    entry["meta"] = json!({"series":info});
                }
                rows.push(entry);
            }
            Ok(Json(json!(rows)))
        })
        .await
}
