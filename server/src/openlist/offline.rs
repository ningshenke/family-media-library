use super::*;
use axum::{http::Method, response::Response};

pub(super) fn routes() -> Router<Store> {
    Router::new()
        .route("/api/v1/nas/{id}/files/{file}/download", get(download))
        .route("/api/v1/nas/{id}/files/{file}/download-guide", get(guide))
        .route("/api/v1/nas/{id}/files/{file}/download-progress", put(save))
}

fn series(id: &str, title: &str, season: Option<u16>, episode: Option<u16>) -> Value {
    match (season, episode) {
        (Some(s), Some(e)) => json!({"id":id,"title":title,"season":s,"episode":e}),
        _ => Value::Null,
    }
}

pub(crate) fn catalog(
    db: &Connection,
    uid: i64,
    admin: bool,
    query: &str,
    id: Option<&str>,
    offset: u32,
) -> Result<Json<Value>> {
    let sql = format!(
        "SELECT f.id,l.id,l.name,f.name,f.mime,w.id,w.title,coalesce(w.audio_kind,w.kind),i.ordinal,
        EXISTS(SELECT 1 FROM nas_sidecar_links j JOIN nas_sidecar_files a ON a.id=j.sidecar WHERE j.file=f.id AND a.format='ASS'),i.season,i.episode
        FROM nas_files f JOIN nas_libraries l ON l.id=f.library
        JOIN nas_work_items i ON i.file=f.id JOIN nas_works w ON w.id=i.work
        WHERE {ACCESS} AND f.available AND (?3 IS NULL OR f.id=?3)
        AND instr(lower(l.name||' '||w.title||' '||f.name),lower(?4))>0
        ORDER BY l.name,l.id,w.title,w.id,i.ordinal,f.id LIMIT 41 OFFSET ?5"
    );
    let embedded = crate::media_settings::enabled(db)?;
    let mut stmt = db.prepare(&sql)?;
    let mut rows = stmt.query(params![uid, admin, id, query, offset])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let fid: String = row.get(0)?;
        let mime: String = row.get(4)?;
        let work: String = row.get(5)?;
        let kind = if mime.starts_with("video/") {
            "video"
        } else if row.get::<_, String>(7)? == "album" {
            "music"
        } else {
            "audiobook"
        };
        let title: String = row.get(6)?;
        items.push(json!({"id":fid,"library":row.get::<_,String>(1)?,"detail":row.get::<_,String>(2)?,
            "title":row.get::<_,String>(3)?,"mime":mime,"collectionId":work,"collection":title,
            "series":series(&work,&title,row.get(10)?,row.get(11)?),
            "canReadEmbedded":embedded && embedded::supported(&mime),
            "kind":kind,"ordinal":row.get::<_,i64>(8)?,"hasStyledSubtitles":crate::video_worker::STYLED && matches!(mime.as_str(),
            "video/mp4" | "video/quicktime" | "video/x-matroska" | "video/webm") && row.get::<_,bool>(9)?,"work":fid,"progress":point(db,uid,&work,&fid)?}));
    }
    let more = items.len() > 40;
    items.truncate(40);
    Ok(Json(
        json!({"items":items,"next":more.then(||offset.saturating_add(40))}),
    ))
}
fn point(db: &Connection, uid: i64, work: &str, fid: &str) -> Result<Value> {
    let (ms, revision, finished) = listen::position(db, uid, fid)?;
    let order: Option<i64> = db
        .query_row(
            "SELECT seq FROM nas_play_events WHERE user_id=? AND file=? AND revision=?",
            params![uid, fid, revision],
            |r| r.get(0),
        )
        .optional()?;
    Ok(
        json!({"chapter":fid,"positionMs":ms,"revision":revision,"finished":finished,"playOrder":order,
        "durationMs":0,"workRevision":listen::latest(db,uid,work)?,"collectionId":work}),
    )
}
pub(crate) fn read_position(
    db: &Connection,
    key: &str,
    lib: &str,
    fid: &str,
) -> Result<(Value, Value)> {
    let uid = access(db, key, lib)?;
    let (work, meta) = db
        .query_row(
            "SELECT i.work,w.title,i.ordinal,i.season,i.episode FROM nas_work_items i JOIN nas_files f ON f.id=i.file JOIN nas_works w ON w.id=i.work
        WHERE f.available AND f.library=? AND i.file=?",
            params![lib, fid],
            |r| {
                let id:String=r.get(0)?;
                let title:String=r.get(1)?;
                let info=series(&id,&title,r.get(3)?,r.get(4)?);
                Ok((id,json!({"collection":title,"ordinal":r.get::<_,i64>(2)?,"series":info})))
            },
        )
        .optional()?
        .ok_or_else(missing)?;
    Ok((point(db, uid, &work, fid)?, meta))
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Checkpoint {
    position_ms: i64,
    revision: i64,
    work_revision: i64,
    finished: bool,
    collection_id: String,
}
async fn save(
    State(s): State<Store>,
    h: HeaderMap,
    Path((lib, fid)): Path<(String, String)>,
    Json(p): Json<Checkpoint>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    if !(0..=3_153_600_000_000).contains(&p.position_ms) {
        return Err(Error::bad("无效的播放位置"));
    }
    s.work(move |db| {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let (current, _) = read_position(&tx, &key, &lib, &fid)?;
        if current["revision"] != p.revision
            || current["workRevision"] != p.work_revision
            || current["collectionId"] != p.collection_id
        {
            return Err(changed());
        }
        let uid = user(&tx, &key)?.id;
        stream::write_position(&tx, uid, &fid, p.position_ms, p.revision, p.finished)?;
        let result = point(&tx, uid, &p.collection_id, &fid)?;
        tx.commit()?;
        Ok(Json(result))
    })
    .await
}
async fn download(
    State(s): State<Store>,
    h: HeaderMap,
    Path((library, file)): Path<(String, String)>,
    method: Method,
) -> Result<Response> {
    let permission = stream::Access::Download {
        session: session(&h)?,
        library,
        file,
    };
    stream::serve(s, permission, method, h).await
}
async fn guide(
    State(s): State<Store>,
    h: HeaderMap,
    Path((lib, fid)): Path<(String, String)>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction()?;
        access(&tx, &key, &lib)?;
        stream::file(&tx, &lib, &fid)?;
        Ok(Json(json!({"sidecars":sidecars::tracks(&tx,&fid)?})))
    })
    .await
}
