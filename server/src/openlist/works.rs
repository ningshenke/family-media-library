use super::*;

pub(super) fn routes() -> Router<Store> {
    Router::new()
        .route("/api/v1/nas/{id}/files/{file}/neighbors", get(neighbors))
        .route("/api/v1/nas/{id}/works", get(list))
        .route("/api/v1/nas/{id}/works/{work}", get(detail))
        .route("/api/v1/nas/{id}/works/{work}/favorite", put(favorite))
        .route("/api/v1/nas/{id}/works/{work}/audio-kind", put(audio_kind))
}

#[derive(Deserialize, Default)]
struct Filter {
    #[serde(default)]
    query: String,
    #[serde(default)]
    favorites: bool,
    #[serde(default)]
    recent: bool,
    #[serde(default)]
    offset: u32,
    season: Option<u16>,
}
#[derive(Deserialize)]
struct Favorite {
    on: bool,
}
#[derive(Deserialize)]
struct AudioKind {
    kind: Option<String>,
}

fn work(db: &Connection, id: &str, library: &str, uid: i64) -> Result<Value> {
    db.query_row("SELECT w.title,coalesce(w.audio_kind,w.kind),w.folder,
        EXISTS(SELECT 1 FROM nas_work_favorites v WHERE v.work=w.id AND v.user_id=?3), w.audio_kind
        FROM nas_works w WHERE w.id=?1 AND w.library=?2 AND EXISTS(SELECT 1 FROM nas_work_items WHERE work=w.id)",
        params![id,library,uid],|row| Ok(json!({"id":id,"title":row.get::<_,String>(0)?,
            "kind":row.get::<_,String>(1)?,"folder":row.get::<_,String>(2)?,"favorite":row.get::<_,bool>(3)?,"audioKind":row.get::<_,Option<String>>(4)?}))
    ).optional()?.ok_or_else(missing)
}

/// Only disclose an indexed work while its household directory is visible to this account.
pub(crate) fn activity_work(
    db: &Connection,
    uid: i64,
    admin: bool,
    id: &str,
    historical: bool,
) -> Result<Option<(String, String)>> {
    let sql = format!(
        "SELECT w.title,coalesce(w.audio_kind,w.kind) FROM nas_works w
        JOIN nas_libraries l ON w.library=l.id WHERE {ACCESS} AND w.id=?3
        AND (?4 OR EXISTS(SELECT 1 FROM nas_work_items i WHERE i.work=w.id))"
    );
    Ok(db
        .prepare_cached(&sql)?
        .query_row(params![uid, admin, id, historical], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?)
}

async fn list(
    State(s): State<Store>,
    h: HeaderMap,
    Path(lib): Path<String>,
    Query(f): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    if f.query.len() > 512 {
        return Err(Error::bad("名称过长"));
    }
    s.work(move|db|{
        let tx=db.transaction()?;
        let uid=access(&tx,&key,&lib)?;
        let mut q=tx.prepare("SELECT w.id,w.title,coalesce(w.audio_kind,w.kind),w.folder,count(i.file),v.user_id IS NOT NULL
            FROM nas_works w JOIN nas_work_items i ON i.work=w.id
            LEFT JOIN nas_work_favorites v ON v.work=w.id AND v.user_id=?1
            LEFT JOIN nas_progress p ON p.file=i.file AND p.user_id=?1
            LEFT JOIN nas_play_events e ON e.file=p.file AND e.user_id=p.user_id AND e.revision=p.revision
            WHERE w.library=?2 AND (NOT ?3 OR v.user_id IS NOT NULL)
            AND instr(lower(w.title||' '||w.folder),lower(?4))>0
            GROUP BY w.id HAVING NOT ?6 OR count(p.file)>0
            ORDER BY CASE WHEN ?6 THEN coalesce(max(e.seq),0) ELSE 0 END DESC,
            w.title COLLATE NOCASE,w.folder,w.id LIMIT 51 OFFSET ?5")?;
        let mut items=q.query_map(params![uid,lib,f.favorites,f.query.trim(),f.offset,f.recent],|r|Ok(json!({
            "id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"kind":r.get::<_,String>(2)?,
            "folder":r.get::<_,String>(3)?,"count":r.get::<_,i64>(4)?,"favorite":r.get::<_,bool>(5)?
        })))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let more=items.len()>50; items.truncate(50);
        Ok(Json(json!({"items":items,"more":more})))
    }).await
}

const ITEM_COLUMNS: &str = concat!(
    "i.file,f.name,f.mime,i.season,i.episode,i.ordinal,(",
    include_str!("../nas_item_title.sql"),
    ")"
);
fn item(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"mime":r.get::<_,String>(2)?,
        "season":r.get::<_,Option<i64>>(3)?,"episode":r.get::<_,Option<i64>>(4)?,"ordinal":r.get::<_,i64>(5)?,"title":r.get::<_,Option<String>>(6)?}),
    )
}

// A second version of one episode remains selectable, but is skipped by sequential playback.
fn neighbor(db: &Connection, work: &str, file: &str, forward: bool) -> Result<Option<Value>> {
    let (op, order) = if forward { (">", "ASC") } else { ("<", "DESC") };
    let sql=format!("SELECT {ITEM_COLUMNS} FROM nas_work_items cur JOIN nas_work_items i ON i.work=cur.work
        JOIN nas_files f ON f.id=i.file WHERE cur.file=?1 AND cur.work=?2 AND i.ordinal {op} cur.ordinal
        AND (cur.episode IS NULL OR (i.season,i.episode)<>(cur.season,cur.episode))
        ORDER BY i.ordinal {order} LIMIT 1");
    Ok(db.query_row(&sql, params![file, work], item).optional()?)
}

pub(super) fn playback(db: &Connection, file: &str) -> Result<Option<Value>> {
    let membership = db
        .query_row(
            "SELECT w.id,w.title,coalesce(w.audio_kind,w.kind),i.season,i.episode
        FROM nas_work_items i JOIN nas_works w ON w.id=i.work WHERE i.file=?",
            [file],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((id, title, kind, season, episode)) = membership else {
        return Ok(None);
    };
    Ok(Some(
        json!({"id":id,"title":title,"kind":kind,"season":season,"episode":episode,
        "previous":neighbor(db,&id,file,false)?,"next":neighbor(db,&id,file,true)?}),
    ))
}

async fn neighbors(
    State(s): State<Store>,
    h: HeaderMap,
    Path((lib, file)): Path<(String, String)>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction()?;
        access(&tx, &key, &lib)?;
        if !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM nas_files WHERE id=? AND library=? AND available)",
            params![file, lib],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(missing());
        }
        Ok(Json(json!(playback(&tx, &file)?)))
    })
    .await
}

fn resume(db: &Connection, work: &str, uid: i64) -> Result<(Value, bool)> {
    let sql=format!("SELECT {ITEM_COLUMNS},coalesce(e.finished,0) FROM nas_work_items i JOIN nas_files f ON f.id=i.file
        JOIN nas_progress p ON p.file=i.file AND p.user_id=?2
        LEFT JOIN nas_play_events e ON e.file=i.file AND e.user_id=p.user_id AND e.revision=p.revision
        WHERE i.work=?1 ORDER BY coalesce(e.seq,0) DESC,i.ordinal DESC LIMIT 1");
    if let Some((last, file, finished)) = db
        .query_row(&sql, params![work, uid], |r| {
            Ok((item(r)?, r.get::<_, String>(0)?, r.get::<_, bool>(7)?))
        })
        .optional()?
    {
        if !finished {
            return Ok((last, false));
        }
        if let Some(next) = neighbor(db, work, &file, true)? {
            return Ok((next, false));
        }
        let first = first(db, work)?;
        return Ok((first, true));
    }
    Ok((first(db, work)?, false))
}
fn first(db: &Connection, work: &str) -> Result<Value> {
    let sql = format!(
        "SELECT {ITEM_COLUMNS} FROM nas_work_items i JOIN nas_files f ON f.id=i.file
        WHERE i.work=? ORDER BY i.ordinal LIMIT 1"
    );
    db.query_row(&sql, [work], item)
        .optional()?
        .ok_or_else(missing)
}
async fn detail(
    State(s): State<Store>,
    h: HeaderMap,
    Path((lib, id)): Path<(String, String)>,
    Query(f): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move|db|{
        let tx=db.transaction()?;
        let uid=access(&tx,&key,&lib)?;
        let mut header=work(&tx,&id,&lib,uid)?;
        if matches!(header["kind"].as_str(), Some("film"|"series")) {
            header["directoryInfo"]=directory_nfo::detail(&tx,&id,f.season)?;
        }
        let (target,replay)=resume(&tx,&id,uid)?;
        let mut seasons=tx.prepare("SELECT DISTINCT season FROM nas_work_items WHERE work=? AND season IS NOT NULL ORDER BY season")?;
        header["seasons"]=json!(seasons.query_map([&id],|r|r.get::<_,u16>(0))?.collect::<rusqlite::Result<Vec<_>>>()?);
        let sql=format!("SELECT {ITEM_COLUMNS},coalesce(p.position_ms,0),coalesce(e.finished,0)
            FROM nas_work_items i JOIN nas_files f ON f.id=i.file LEFT JOIN nas_progress p ON p.file=i.file AND p.user_id=?1
            LEFT JOIN nas_play_events e ON e.file=i.file AND e.user_id=p.user_id AND e.revision=p.revision
            WHERE i.work=?2 AND (?3 IS NULL OR i.season=?3) ORDER BY i.ordinal LIMIT 51 OFFSET ?4");
        let mut q=tx.prepare(&sql)?;
        let mut parts=q.query_map(params![uid,id,f.season,f.offset],|r|{
            let mut part=item(r)?;
            part["positionMs"]=json!(r.get::<_,i64>(7)?);
            part["finished"]=json!(r.get::<_,bool>(8)?);
            Ok(part)
        })?.collect::<rusqlite::Result<Vec<_>>>()?;
        header["more"]=json!(parts.len()>50);parts.truncate(50);
        header["items"]=json!(parts);header["resume"]=target;header["replay"]=json!(replay);
        Ok(Json(header))
    }).await
}

async fn favorite(
    State(s): State<Store>,
    h: HeaderMap,
    Path((lib, id)): Path<(String, String)>,
    Json(f): Json<Favorite>,
) -> Result<StatusCode> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction()?;
        let uid = access(&tx, &key, &lib)?;
        work(&tx, &id, &lib, uid)?;
        if f.on {
            tx.execute(
                "INSERT OR IGNORE INTO nas_work_favorites(user_id,work) VALUES(?,?)",
                params![uid, id],
            )?;
        } else {
            tx.execute(
                "DELETE FROM nas_work_favorites WHERE user_id=? AND work=?",
                params![uid, id],
            )?;
        }
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}
async fn audio_kind(
    State(s): State<Store>,
    h: HeaderMap,
    Path((lib, id)): Path<(String, String)>,
    Json(f): Json<AudioKind>,
) -> Result<StatusCode> {
    if !matches!(f.kind.as_deref(), None | Some("audiobook" | "album")) {
        return Err(Error::bad("请选择音乐专辑或有声书"));
    }
    let key = session(&h)?;
    s.work(move|db|{
        let tx=db.transaction()?;
        user(&tx,&key)?.require_admin()?;access(&tx,&key,&lib)?;
        if tx.execute("UPDATE nas_works SET audio_kind=? WHERE id=? AND library=? AND kind IN('album','audiobook')
            AND EXISTS(SELECT 1 FROM nas_work_items WHERE work=nas_works.id)",params![f.kind,id,lib])?!=1{return Err(missing())}
        tx.commit()?;Ok(StatusCode::NO_CONTENT)
    }).await
}
