use super::*;
use axum::{http::Method, response::Response};
use rusqlite::TransactionBehavior;

pub(super) fn routes() -> Router<Store> {
    Router::new()
        .route("/api/v1/nas/{id}/files/{file}/listen", post(start))
        .route("/api/v1/nas/listen", get(plan).put(save))
        .route("/api/v1/nas/listen/activity", put(activity))
        .route("/api/v1/nas/listen/rate", put(rate))
        .route("/api/v1/nas/listen/guide/{file}", get(guide))
        .route("/api/v1/nas/audio/{token}/{file}", get(play))
}

struct Grant {
    id: String,
    session: String,
    work: String,
    library: String,
    library_revision: i64,
    selected: String,
    cursor: i64,
    duration: i64,
    previous_cursor: Option<i64>,
    auto_next: bool,
}
#[derive(Clone, Copy)]
enum Credential {
    Control,
    Stream,
    Recovery,
}
fn find(db: &Connection, token: &str, credential: Credential) -> Result<Option<Grant>> {
    let clause = match credential {
        Credential::Control => "g.control=? AND g.valid_until>unixepoch()",
        Credential::Stream => "g.stream=? AND g.valid_until>unixepoch()",
        Credential::Recovery => "g.id=? AND g.recover_until>unixepoch()",
    };
    let sql = format!(
        "SELECT g.id,g.session,g.work,w.library,g.library_revision,g.selected,
                               g.cursor,g.duration,g.auto_next,g.previous_cursor
                        FROM nas_listening g JOIN nas_works w ON w.id=g.work WHERE {clause}"
    );
    let grant = db
        .query_row(&sql, [token], |row| {
            Ok(Grant {
                id: row.get(0)?,
                session: row.get(1)?,
                work: row.get(2)?,
                library: row.get(3)?,
                library_revision: row.get(4)?,
                selected: row.get(5)?,
                cursor: row.get(6)?,
                duration: row.get(7)?,
                auto_next: row.get(8)?,
                previous_cursor: row.get(9)?,
            })
        })
        .optional()?;
    Ok(grant)
}
// This cursor covers all chapters of one account's work, including writes from older web clients.
// The first unused position is 1, which is also a valid cold-recovery revision.
pub(super) fn latest(db: &Connection, uid: i64, work: &str) -> Result<i64> {
    let sql = "SELECT coalesce(max(e.seq),0)+1 FROM nas_work_items i
               JOIN nas_play_events e ON e.file=i.file WHERE i.work=? AND e.user_id=?";
    Ok(db.query_row(sql, params![work, uid], |row| row.get(0))?)
}
fn authorize(db: &Connection, g: &Grant) -> Result<i64> {
    let uid = access(db, &g.session, &g.library)?;
    let version: i64 = db.query_row(
        "SELECT revision FROM nas_libraries WHERE id=?",
        [&g.library],
        |r| r.get(0),
    )?;
    if version != g.library_revision {
        return Err(changed());
    }
    if latest(db, uid, &g.work)? != g.cursor {
        return Err(Error::conflict(
            "另一客户端已更新作品进度，请从家庭存储重新打开",
        ));
    }
    Ok(uid)
}
fn controlled(db: &Connection, key: &str) -> Result<(Grant, i64)> {
    let g = find(db, key, Credential::Control)?.ok_or_else(missing)?;
    let uid = authorize(db, &g)?;
    Ok((g, uid))
}
fn part(db: &Connection, g: &Grant, fid: &str) -> Result<File> {
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM nas_work_items WHERE work=? AND file=?)",
        params![g.work, fid],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(missing());
    }
    let file = stream::file(db, &g.library, fid)?;
    if !file.mime.starts_with("audio/") {
        return Err(missing());
    }
    Ok(file)
}
fn credentials(control: &str, stream: &str, id: &str, cursor: i64) -> Value {
    json!({"nas":true,"control":control,"stream":stream,"recovery":id,"revision":cursor})
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Start {
    auto_next: bool,
}
async fn start(
    State(s): State<Store>,
    h: HeaderMap,
    Path((lib, fid)): Path<(String, String)>,
    Json(options): Json<Start>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid = access(&tx, &key, &lib)?;
        let sql = "SELECT w.id,l.revision FROM nas_files f
                   JOIN nas_work_items i ON i.file=f.id JOIN nas_works w ON w.id=i.work
                   JOIN nas_libraries l ON l.id=w.library
                   WHERE f.id=? AND l.id=? AND f.available AND f.mime LIKE 'audio/%'";
        let (work, version): (String, i64) = tx.query_row(sql, params![fid,lib], |row| {
            Ok((row.get(0)?, row.get(1)?))
        }).optional()?.ok_or_else(missing)?;
        let cursor = latest(&tx, uid, &work)?;
        let (id, control, stream) = (auth::token(), auth::token(), auth::token());
        tx.execute("DELETE FROM nas_listening WHERE recover_until<=unixepoch()", [])?;
        let trim = "DELETE FROM nas_listening WHERE id IN
                    (SELECT id FROM nas_listening WHERE session=? ORDER BY rowid DESC LIMIT -1 OFFSET 31)";
        tx.execute(trim, [&key])?;
        let insert = "INSERT INTO nas_listening(id,control,stream,session,work,selected,
                      library_revision,cursor,auto_next,valid_until,recover_until)
                      VALUES(?,?,?,?,?,?,?,?,?,unixepoch()+43200,unixepoch()+604800)";
        tx.execute(insert, params![id, auth::digest(control.as_bytes()), auth::digest(stream.as_bytes()),
                                   key, work, fid, version, cursor, options.auto_next])?;
        tx.commit()?;
        Ok(Json(credentials(&control, &stream, &id, cursor)))
    }).await
}

pub(crate) fn recover(db: &Connection, key: &str, id: &str) -> Result<Option<Value>> {
    let Some(g) = find(db, id, Credential::Recovery)? else {
        return Ok(None);
    };
    if g.session != key {
        return Err(missing());
    }
    authorize(db, &g)?;
    part(db, &g, &g.selected)?;
    let (control, stream) = (auth::token(), auth::token());
    db.execute(
        "UPDATE nas_listening SET control=?,stream=?,valid_until=unixepoch()+43200 WHERE id=?",
        params![
            auth::digest(control.as_bytes()),
            auth::digest(stream.as_bytes()),
            id
        ],
    )?;
    Ok(Some(credentials(&control, &stream, id, g.cursor)))
}
pub(super) fn position(db: &Connection, uid: i64, fid: &str) -> Result<(i64, i64, bool)> {
    let sql = "SELECT p.position_ms,p.revision,coalesce(e.finished,0) FROM nas_progress p
               LEFT JOIN nas_play_events e ON e.file=p.file AND e.user_id=p.user_id AND e.revision=p.revision
               WHERE p.user_id=? AND p.file=?";
    let saved = db
        .query_row(sql, params![uid, fid], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .optional()?;
    Ok(saved.unwrap_or_default())
}
async fn plan(State(s): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction()?;
        let (grant, uid) = controlled(&tx, &key)?;
        part(&tx, &grant, &grant.selected)?;
        let sql = "SELECT title,coalesce(audio_kind,kind)='album' FROM nas_works WHERE id=?";
        let (title, music): (String, bool) =
            tx.query_row(sql, [&grant.work], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let sql = "SELECT f.id,f.name FROM nas_work_items i JOIN nas_files f ON f.id=i.file
                   WHERE i.work=? AND f.available AND f.mime LIKE 'audio/%' ORDER BY i.ordinal";
        let mut q = tx.prepare(sql)?;
        let rows = q.query_map([&grant.work], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        let mut chapters = Vec::new();
        let mut bytes = 0;
        for row in rows {
            let (id, name) = row?;
            let entry = json!({"id": id, "title": name});
            bytes += entry.to_string().len() + 1;
            if bytes > 3 * 1024 * 1024 {
                return Err(Error::bad(
                    "此作品的曲目目录超过后台播放器容量，可在网页播放器继续收听",
                ));
            }
            chapters.push(entry);
        }
        let (ms, _, finished) = position(&tx, uid, &grant.selected)?;
        let rate = tx
            .query_row(
                "SELECT percent FROM audio_rates WHERE user_id=? AND music=?",
                params![uid, music],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            .unwrap_or(100);
        let progress = json!({"chapter":grant.selected, "revision":grant.cursor,
            "positionMs":if finished {0} else {ms}, "durationMs":grant.duration});
        Ok(Json(
            json!({"title":title,"kind":if music {"music"} else {"audiobook"},
            "nasActivityVersion":1,"autoNext":grant.auto_next,"chapters":chapters,"ratePercent":rate,"progress":progress}),
        ))
    })
    .await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Point {
    chapter: String,
    revision: i64,
    position_ms: i64,
    duration_ms: i64,
    #[serde(default)]
    finished: bool,
}
async fn save(State(s): State<Store>, h: HeaderMap, Json(p): Json<Point>) -> Result<Json<Value>> {
    let key = session(&h)?;
    if !(1..=3_153_600_000_000).contains(&p.duration_ms)
        || !(0..=p.duration_ms).contains(&p.position_ms)
    {
        return Err(Error::bad("无效收听位置"));
    }
    s.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (grant, uid) = controlled(&tx, &key)?;
        part(&tx, &grant, &p.chapter)?;
        let (ms, revision, finished) = position(&tx, uid, &p.chapter)?;
        if grant.cursor != p.revision {
            let duplicate = grant.previous_cursor == Some(p.revision)
                && grant.selected == p.chapter
                && ms == p.position_ms
                && finished == p.finished
                && grant.duration == p.duration_ms;
            return if duplicate {
                Ok(Json(json!({"revision": grant.cursor})))
            } else {
                Err(changed())
            };
        }
        stream::write_position(&tx, uid, &p.chapter, p.position_ms, revision, p.finished)?;
        let cursor = latest(&tx, uid, &grant.work)?;
        let update =
            "UPDATE nas_listening SET selected=?,previous_cursor=cursor,cursor=?,duration=?,
                      valid_until=unixepoch()+43200,recover_until=unixepoch()+604800 WHERE id=?";
        tx.execute(update, params![p.chapter, cursor, p.duration_ms, grant.id])?;
        tx.commit()?;
        Ok(Json(json!({"revision":cursor})))
    })
    .await
}

#[derive(Deserialize)]
struct Rate {
    percent: i64,
}
async fn activity(
    State(s): State<Store>,
    h: HeaderMap,
    Json(batch): Json<crate::activity::AudioBatch>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (g, uid) = controlled(&tx, &key)?;
        part(&tx, &g, &g.selected)?;
        let music = tx.query_row(
            "SELECT coalesce(audio_kind,kind)='album' FROM nas_works WHERE id=?",
            [&g.work],
            |r| r.get(0),
        )?;
        crate::activity::nas_audio_time(&tx, uid, &g.work, music, batch)?;
        tx.commit()?;
        Ok(Json(json!({"saved":true})))
    })
    .await
}

async fn rate(State(s): State<Store>, h: HeaderMap, Json(rate): Json<Rate>) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (grant, uid) = controlled(&tx, &key)?;
        if !matches!(
            rate.percent,
            50 | 75 | 100 | 125 | 150 | 175 | 200 | 250 | 300
        ) {
            return Err(Error::bad("无效倍速"));
        }
        let sql = "INSERT INTO audio_rates(user_id,music,percent)
                   SELECT ?,coalesce(audio_kind,kind)='album',? FROM nas_works WHERE id=?
                   ON CONFLICT(user_id,music) DO UPDATE SET percent=excluded.percent";
        tx.execute(sql, params![uid, rate.percent, grant.work])?;
        tx.commit()?;
        Ok(Json(json!({"ratePercent":rate.percent})))
    })
    .await
}

pub(super) fn stream_grant(db: &Connection, key: &str, fid: &str) -> Result<(Config, File)> {
    let g = find(db, key, Credential::Stream)?.ok_or_else(missing)?;
    authorize(db, &g)?;
    Ok((config(db, &g.library)?, part(db, &g, fid)?))
}
async fn play(
    State(s): State<Store>,
    Path((token, fid)): Path<(String, String)>,
    method: Method,
    h: HeaderMap,
) -> Result<Response> {
    if token.len() != 64 {
        return Err(missing());
    }
    stream::serve(
        s,
        stream::Access::Audio(auth::digest(token.as_bytes()), fid),
        method,
        h,
    )
    .await
}
async fn guide(
    State(s): State<Store>,
    h: HeaderMap,
    Path(fid): Path<String>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let data = s.work({
        let key = key.clone();
        let fid = fid.clone();
        move |db| {
            let tx = db.transaction()?;
            let (grant, _) = controlled(&tx, &key)?;
            part(&tx, &grant, &fid)?;
            let sql = "SELECT a.id FROM nas_sidecar_links l JOIN nas_sidecar_files a ON a.id=l.sidecar
                       WHERE l.file=? AND a.format='LRC' ORDER BY a.name COLLATE NOCASE,a.name LIMIT 1";
            let asset: Option<String> = tx.query_row(sql, [&fid], |r| r.get(0)).optional()?;
            Ok(asset.map(|id| (grant.session, (grant.library,fid,id))))
        }
    }).await?;
    let Some((session, ids)) = data else {
        return Ok(Json(json!({"lines":[],"text":"","chapters":[]})));
    };
    let body = sidecars::read_as(&s, session, ids).await?;
    s.work(move |db| {
        let tx = db.transaction()?;
        let (g, _) = controlled(&tx, &key)?;
        part(&tx, &g, &fid)?;
        Ok(body)
    })
    .await
}
