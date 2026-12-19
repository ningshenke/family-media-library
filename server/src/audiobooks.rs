pub(crate) mod group;
use crate::{
    auth::{digest, session, token, user},
    db::{Error, Result, Store},
    video_scan::modified_ns,
    video_stream,
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, Method, StatusCode},
    response::Response,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fs::File;

fn missing() -> Error {
    Error(
        StatusCode::NOT_FOUND,
        "音频不在当前目录，请刷新曲目或书目".into(),
    )
}
fn expired() -> Error {
    Error(
        StatusCode::UNAUTHORIZED,
        "收听授权已结束，请重新打开".into(),
    )
}

#[derive(Deserialize, Default)]
pub struct Search {
    #[serde(default)]
    q: String,
}

pub async fn list(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(search): Query<Search>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    if search.q.len() > 500 {
        return Err(Error::bad("搜索词过长"));
    }
    let configured = store.audiobooks.is_some();
    store.work(move|db|{
        let uid=user(db,&key)?.id;
        crate::file_organizer::browse(db, uid)?;
        let mut q=db.prepare("SELECT b.id,b.title,(SELECT count(*) FROM audio_chapters c WHERE c.book=b.id AND c.available=1) AS chapters,
              c.title,p.position_ms,p.updated_at,c.id,c.available,p.duration_ms,
              (SELECT n.title FROM audio_chapters n WHERE n.book=b.id AND n.available
                AND (n.ordinal,n.id)>(c.ordinal,c.id) ORDER BY n.ordinal,n.id LIMIT 1)
              FROM audio_books b LEFT JOIN audio_progress p ON p.book=b.id AND p.user_id=?1
              LEFT JOIN audio_chapters c ON c.id=p.chapter
              WHERE (chapters>0 OR (p.user_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM archived_media a WHERE a.kind='audiobooks' AND a.item=p.chapter)))
              AND NOT EXISTS(SELECT 1 FROM music_albums m WHERE m.book=b.id)
              AND (?2='' OR instr(lower(b.title),lower(?2)) OR EXISTS(
                SELECT 1 FROM audio_chapters n WHERE n.book=b.id AND n.available AND instr(lower(n.title),lower(?2))))
              ORDER BY p.updated_at DESC,b.title,b.id")?;
        let rows=q.query_map(params![uid, search.q.trim()],|r| {
            let position=r.get::<_,Option<i64>>(4)?;
            let duration=r.get::<_,Option<i64>>(8)?;
            let available=r.get::<_,Option<bool>>(7)?.unwrap_or(false);
            let next=r.get::<_,Option<String>>(9)?;
            let ended=available && duration.unwrap_or(0)>0 && position==duration;
            Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"chapters":r.get::<_,i64>(2)?,
                "lastChapter":r.get::<_,Option<String>>(3)?,"positionMs":position,"updatedAt":r.get::<_,Option<i64>>(5)?,
                "lastId":r.get::<_,Option<String>>(6)?,"lastAvailable":available,"durationMs":duration,
                "finished":ended && next.is_none(),"playNext":if ended {next} else {None}
            }))
        })?;
        Ok(Json(json!({"configured":configured,"books":rows.collect::<rusqlite::Result<Vec<_>>>()?})))
    }).await
}

// One summary per visible work. Keep the saved chapter separate from the
// next playable one: a specific hit always plays that exact track.
pub(crate) fn listening_summary(db: &Connection, uid: i64, book: &str) -> Result<Value> {
    let mut query = db.prepare_cached(
        "SELECT b.title,a.artist,
            (SELECT count(*) FROM audio_chapters WHERE book=b.id AND available=1),
            p.chapter IS NOT NULL AND c.id IS NULL,c.id,c.title,p.position_ms,p.duration_ms,n.id,n.title
         FROM audio_books b LEFT JOIN music_albums a ON a.book=b.id
         LEFT JOIN audio_progress p ON p.book=b.id AND p.user_id=?1
         LEFT JOIN audio_display c ON c.id=p.chapter AND c.book=b.id AND c.available=1
         LEFT JOIN audio_display n ON n.id=(
            SELECT t.id FROM audio_chapters t WHERE t.book=b.id AND t.available=1
                AND (t.ordinal,t.id)>(c.ordinal,c.id) ORDER BY t.ordinal,t.id LIMIT 1)
         WHERE b.id=?2",
    )?;
    Ok(query.query_row(params![uid, book], |row| {
        Ok(json!({
            "id":book, "title":row.get::<_,String>(0)?, "artist":row.get::<_,Option<String>>(1)?,
            "count":row.get::<_,i64>(2)?, "missing":row.get::<_,bool>(3)?,
            "lastId":row.get::<_,Option<String>>(4)?, "lastTitle":row.get::<_,Option<String>>(5)?,
            "positionMs":row.get::<_,Option<i64>>(6)?, "durationMs":row.get::<_,Option<i64>>(7)?,
            "nextId":row.get::<_,Option<String>>(8)?, "nextTitle":row.get::<_,Option<String>>(9)?
        }))
    })?)
}

// Refresh one card after a player switches works. Do not fetch every chapter
// of a long audiobook, replace the current list or issue a playback grant.
pub async fn resume(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            crate::file_organizer::browse(db, uid)?;
            let available: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM audio_chapters WHERE book=? AND available=1)",
                [&book],
                |row| row.get(0),
            )?;
            if !available {
                return Err(missing());
            }
            Ok(Json(listening_summary(db, uid, &book)?))
        })
        .await
}

// Browsing the directory never issues a playback grant or advances progress.
pub async fn chapters(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            crate::file_organizer::browse(db, uid)?;
            let mut query = db.prepare(
                "SELECT id,title FROM audio_chapters
             WHERE book=? AND available AND NOT is_music ORDER BY ordinal,id",
            )?;
            let rows = query
                .query_map([&book], |row| {
                    Ok(json!({"id":row.get::<_,String>(0)?, "title":row.get::<_,String>(1)?}))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            if rows.is_empty() {
                return Err(missing());
            }
            Ok(Json(
                json!({"chapters":rows,"listen":listening_summary(db,uid,&book)?}),
            ))
        })
        .await
}

// Control and streaming grants are independent. A media URL can never write a listener's position.
pub async fn play(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
    selection: Option<Json<Selection>>,
) -> Result<Json<Value>> {
    grant(
        store,
        session(&headers)?,
        book,
        false,
        selection.and_then(|v| v.0.track),
    )
    .await
}
#[derive(Default, Deserialize)]
pub struct Selection {
    track: Option<String>,
}
pub async fn play_music(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
    selection: Option<Json<Selection>>,
) -> Result<Json<Value>> {
    grant(
        store,
        session(&headers)?,
        id,
        true,
        selection.and_then(|value| value.0.track),
    )
    .await
}
async fn grant(
    store: Store,
    key: String,
    book: String,
    music: bool,
    track: Option<String>,
) -> Result<Json<Value>> {
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=user(&tx,&key)?.id;
        if !tx.query_row("SELECT EXISTS(SELECT 1 FROM audio_chapters WHERE book=? AND is_music=? AND available=1 AND (?3 IS NULL OR id=?3))",params![book,music,track],|r|r.get::<_,bool>(0))? {return Err(missing())}
        let saved=progress(&tx,uid,&book)?;
        let revision=saved["revision"].as_i64().unwrap_or(0);
        let initial=(!saved["chapter"].is_null() && track.as_ref().is_none_or(|id| saved["chapter"]==*id)).then_some(revision);
        let (control,grant)=issue(&tx,&key,&book,initial,false)?;
        if let Some(id)=track {
            tx.execute("INSERT INTO music_starts VALUES(?,?,?)",params![control,id,revision])?;
        }
        tx.commit()?;
        Ok(Json(grant))
    }).await
}

// Recovery ids are references. Only the original, still authenticated login can redeem one.
fn issue(
    db: &Connection,
    key: &str,
    book: &str,
    revision: Option<i64>,
    restored: bool,
) -> Result<(String, Value)> {
    let control = token();
    let stream = token();
    let id = token();
    let hash = digest(control.as_bytes());
    db.execute("DELETE FROM audio_grants WHERE expires<=unixepoch()", [])?;
    db.execute("DELETE FROM audio_grants WHERE control IN(SELECT control FROM audio_grants WHERE session_digest=? ORDER BY rowid DESC LIMIT -1 OFFSET 31)",[key])?;
    db.execute(
        "INSERT INTO audio_grants VALUES(?,?,?,?,unixepoch()+28800)",
        params![hash, digest(stream.as_bytes()), key, book],
    )?;
    db.execute("DELETE FROM audio_recovery WHERE expires<=unixepoch()", [])?;
    db.execute("DELETE FROM audio_recovery WHERE id IN(SELECT id FROM audio_recovery WHERE session_digest=? ORDER BY rowid DESC LIMIT -1 OFFSET 63)",[key])?;
    db.execute(
        "INSERT INTO audio_recovery VALUES(?,?,?,?,?,?,unixepoch()+604800)",
        params![id, hash, key, book, revision, restored],
    )?;
    Ok((
        hash,
        json!({"control":control,"stream":stream,"recovery":id}),
    ))
}

#[derive(Deserialize)]
pub struct Recovery {
    id: String,
}

pub async fn recover(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<Recovery>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=user(&tx,&key)?.id;
        if input.id.len()!=64 {return Err(missing())}
        if let Some(grant)=group::recover(&tx,&key,&input.id)?{tx.commit()?;return Ok(Json(grant))}
        if let Some(grant)=crate::openlist::listen::recover(&tx,&key,&input.id)?{tx.commit()?;return Ok(Json(grant))}
        if let Some(grant)=crate::queue_player::recover(&tx,&key,uid,&input.id)?{tx.commit()?;return Ok(Json(grant))}
        let (book,revision,expires):(String,Option<i64>,i64)=tx.query_row(
            "SELECT book,revision,expires FROM audio_recovery WHERE id=? AND session_digest=? AND expires>unixepoch()",
            params![input.id,key],|r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or_else(missing)?;
        require_recoverable(&tx,uid,&book,revision)?;
        let (control,mut grant)=issue(&tx,&key,&book,revision,true)?;
        // Merely reopening a paused queue must not extend the recovery window.
        tx.execute("UPDATE audio_recovery SET expires=? WHERE control=?",params![expires,control])?;
        grant["revision"]=json!(revision);
        tx.commit()?;
        Ok(Json(grant))
    }).await
}

fn require_recoverable(db: &Connection, uid: i64, book: &str, revision: Option<i64>) -> Result<()> {
    let eligible = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM audio_progress p JOIN audio_chapters c ON c.id=p.chapter AND c.book=p.book
            WHERE p.user_id=? AND p.book=? AND p.revision=? AND c.available AND (p.position_ms < p.duration_ms OR EXISTS(
                SELECT 1 FROM audio_chapters n WHERE n.book=c.book AND n.available AND (n.ordinal,n.id)>(c.ordinal,c.id))))",
        params![uid,book,revision], |r| r.get::<_,bool>(0))?;
    if !eligible {
        return Err(Error::conflict(
            "上次收听位置已更新、已播完或不可用，请从音频库继续",
        ));
    }
    Ok(())
}

pub(crate) fn listener(db: &Connection, key: &str) -> Result<(i64, String)> {
    db.query_row("SELECT s.user_id,g.book FROM audio_grants g JOIN sessions s ON s.digest=g.session_digest WHERE g.control=? AND g.expires>unixepoch() AND s.expires>unixepoch()",
        [key],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or_else(expired)
}

pub(crate) fn progress(db: &Connection, uid: i64, book: &str) -> Result<Value> {
    Ok(db.query_row("SELECT chapter,position_ms,duration_ms,revision FROM audio_progress WHERE user_id=? AND book=?",params![uid,book],|r|Ok(json!({
        "chapter":r.get::<_,String>(0)?,"positionMs":r.get::<_,i64>(1)?,"durationMs":r.get::<_,i64>(2)?,"revision":r.get::<_,i64>(3)?
    }))).optional()?.unwrap_or_else(||json!({"chapter":null,"positionMs":0,"durationMs":0,"revision":0})))
}

pub async fn plan(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move|db|{
        let tx=db.transaction()?;
        if let Some(run)=group::lookup(&tx,&key)?{return Ok(Json(run.plan(&tx)?))}
        let (uid,book)=listener(&tx,&key)?;
        let title:String=tx.query_row("SELECT title FROM audio_books WHERE id=?",[&book],|r|r.get(0))?;
        let mut q=tx.prepare("SELECT id,title,mime,CASE WHEN is_music THEN artist END,album FROM audio_display WHERE book=? AND available ORDER BY ordinal,id")?;
        let chapters=q.query_map([&book],|r|Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"type":r.get::<_,String>(2)?,"artist":r.get::<_,Option<String>>(3)?,"album":r.get::<_,String>(4)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        if chapters.is_empty(){return Err(missing())}
        let music=tx.query_row("SELECT EXISTS(SELECT 1 FROM music_albums WHERE book=?)",[&book],|r|r.get::<_,bool>(0))?;
        let mut saved=progress(&tx,uid,&book)?;
        let restored:Option<Option<i64>>=tx.query_row("SELECT revision FROM audio_recovery WHERE control=? AND restored",[&key],|r|r.get(0)).optional()?;
        if let Some(revision)=restored { require_recoverable(&tx,uid,&book,revision)?; }
        let start:Option<String>=tx.query_row("SELECT s.chapter FROM music_starts s JOIN audio_chapters c ON c.id=s.chapter WHERE s.control=? AND s.revision=? AND c.available",params![key,saved["revision"].as_i64()],|r|r.get(0)).optional()?;
        if let Some(id)=&start && saved["chapter"]!=*id {
            saved["chapter"]=json!(id); saved["positionMs"]=json!(0); saved["durationMs"]=json!(0);
        }
        let mut play_from=json!({"chapter":saved["chapter"],"positionMs":saved["positionMs"]});
        if saved["durationMs"].as_i64().unwrap_or(0)>0 && saved["durationMs"]==saved["positionMs"] {
            play_from["positionMs"]=json!(0);
            if start.is_none() && let Some(at)=chapters.iter().position(|c|c["id"]==saved["chapter"]) && let Some(next)=chapters.get(at+1) {
                play_from["chapter"]=next["id"].clone();
            }
        }
        let rate=tx.query_row("SELECT percent FROM audio_rates WHERE user_id=? AND music=?",params![uid,music],|r|r.get::<_,i64>(0)).optional()?.unwrap_or(100);
        Ok(Json(json!({"id":book,"title":title,"activityVersion":1,"ratePercent":rate,"playFrom":play_from,"kind":if music{"music"}else{"audiobook"},"chapters":chapters,"progress":saved})))
    }).await
}

#[derive(Deserialize)]
pub struct Rate {
    percent: i64,
}

pub async fn set_rate(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(rate): Json<Rate>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let (uid, book) = match group::work(&tx, &key, None)? {
                Some(pair) => pair,
                None => listener(&tx, &key)?,
            };
            if !matches!(
                rate.percent,
                50 | 75 | 100 | 125 | 150 | 175 | 200 | 250 | 300
            ) {
                return Err(Error::bad("请选择可用的播放倍速"));
            }
            tx.execute(
                "INSERT INTO audio_rates(user_id,music,percent)
            VALUES(?,EXISTS(SELECT 1 FROM music_albums WHERE book=?),?)
            ON CONFLICT(user_id,music) DO UPDATE SET percent=excluded.percent",
                params![uid, book, rate.percent],
            )?;
            tx.commit()?;
            Ok(Json(json!({"ratePercent":rate.percent})))
        })
        .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    chapter: String,
    position_ms: i64,
    duration_ms: i64,
    revision: i64,
}
pub async fn save(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<Checkpoint>,
) -> Result<Json<Value>> {
    save_checkpoint(store, session(&headers)?, input, false).await
}

pub async fn save_download(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<Checkpoint>,
) -> Result<Json<Value>> {
    save_checkpoint(store, session(&headers)?, input, true).await
}

fn write_position(tx: &Connection, uid: i64, book: &str, input: &Checkpoint) -> Result<()> {
    tx.execute("INSERT INTO audio_progress VALUES(?,?,?,?,?,1,unixepoch()) ON CONFLICT(user_id,book) DO UPDATE SET chapter=excluded.chapter,position_ms=excluded.position_ms,
              duration_ms=excluded.duration_ms,revision=revision+1,updated_at=excluded.updated_at",params![uid,book,input.chapter,input.position_ms,input.duration_ms])?;
    Ok(())
}

async fn save_checkpoint(
    store: Store,
    key: String,
    input: Checkpoint,
    from_download: bool,
) -> Result<Json<Value>> {
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !(1..=9_007_199_254_740_991).contains(&input.duration_ms) || !(0..=input.duration_ms).contains(&input.position_ms) || input.revision<0 {return Err(Error::bad("听书位置须在章节时长内"))}
        if !from_download && let Some(run)=group::lookup(&tx,&key)?{let saved=run.save(&tx,&input)?;tx.commit()?;return Ok(Json(saved))}
        let (uid,book)=if from_download {
            (user(&tx,&key)?.id,tx.query_row("SELECT book FROM audio_chapters WHERE id=? AND available",[&input.chapter],|r|r.get(0)).optional()?.ok_or_else(missing)?)
        } else {listener(&tx,&key)?};
        let control=(!from_download).then_some(&key);
        if !tx.query_row("SELECT EXISTS(SELECT 1 FROM audio_chapters WHERE id=? AND book=? AND available=1)",params![input.chapter,book],|r|r.get::<_,bool>(0))? {return Err(missing())}
        let prior=progress(&tx,uid,&book)?;
        if prior["revision"]!=input.revision {
            if input.revision.checked_add(1)==prior["revision"].as_i64() && prior["chapter"]==input.chapter && prior["positionMs"]==input.position_ms && prior["durationMs"]==input.duration_ms {return Ok(Json(prior))}
            return Err(Error::conflict("另一设备已更新收听位置，请重新打开"));
        }
        if tx.query_row("SELECT EXISTS(SELECT 1 FROM audio_recovery WHERE control=? AND restored AND revision IS NULL)",[control],|r|r.get::<_,bool>(0))? {
            return Err(Error::conflict("其他设备已更新收听位置，请重新打开"));
        }
        write_position(&tx,uid,&book,&input)?;
        group::invalidate(&tx,uid,None)?;
        let saved=progress(&tx,uid,&book)?;
        // A legacy album client can also advance the album currently playing from a queue.
        tx.execute("UPDATE queue_positions SET revision=revision+1 WHERE owner=? AND EXISTS(
            SELECT 1 FROM audio_chapters c WHERE c.id=queue_positions.chapter AND c.is_music AND c.book=?)",params![uid,book])?;
        tx.execute("UPDATE audio_recovery SET revision=NULL WHERE control IS NOT ? AND revision IS NOT NULL AND session_digest IN (SELECT digest FROM sessions WHERE user_id=?)",params![control,uid])?;
        tx.execute("UPDATE audio_recovery SET revision=?,expires=unixepoch()+604800 WHERE control=?",params![saved["revision"].as_i64(),control])?;
        tx.commit()?;
        Ok(Json(saved))
    }).await
}

pub async fn stream(
    State(store): State<Store>,
    Path((ticket, chapter)): Path<(String, String)>,
    method: Method,
    headers: HeaderMap,
) -> Result<Response> {
    if ticket.len() != 64 {
        return Err(expired());
    }
    stream_chapter(
        store,
        chapter,
        method,
        headers,
        Access::Stream(digest(ticket.as_bytes())),
    )
    .await
}
pub async fn download(
    State(store): State<Store>,
    Path(chapter): Path<String>,
    method: Method,
    headers: HeaderMap,
) -> Result<Response> {
    let key = session(&headers)?;
    stream_chapter(store, chapter, method, headers, Access::Account(key)).await
}
enum Access {
    Stream(String),
    Account(String),
}
async fn stream_chapter(
    store: Store,
    chapter: String,
    method: Method,
    headers: HeaderMap,
    access: Access,
) -> Result<Response> {
    let source = open_audio(&store, chapter, access).await?;
    video_stream::serve_file(
        source.file,
        &source.id,
        &source.mime,
        source.size,
        None,
        method,
        &headers,
    )
    .await
}
pub async fn stream_art(
    State(store): State<Store>,
    Path((ticket, chapter)): Path<(String, String)>,
) -> Result<Response> {
    if ticket.len() != 64 {
        return Err(expired());
    }
    let source = open_audio(&store, chapter, Access::Stream(digest(ticket.as_bytes()))).await?;
    crate::media_art::playing(store, source).await
}

pub async fn download_art(
    State(store): State<Store>,
    Path(chapter): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    let source = open_audio(&store, chapter, Access::Account(session(&headers)?)).await?;
    crate::media_art::playing(store, source).await
}

pub async fn stream_guide(
    State(store): State<Store>,
    Path((ticket, chapter)): Path<(String, String)>,
) -> Result<Json<Value>> {
    if ticket.len() != 64 {
        return Err(expired());
    }
    let source = open_audio(&store, chapter, Access::Stream(digest(ticket.as_bytes()))).await?;
    crate::audio_guide::read(source).await
}
pub async fn download_guide(
    State(store): State<Store>,
    Path(chapter): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let source = open_audio(&store, chapter, Access::Account(session(&headers)?)).await?;
    crate::audio_guide::read(source).await
}
async fn open_audio(
    store: &Store,
    chapter: String,
    access: Access,
) -> Result<crate::audio_guide::Source> {
    let audio_root = store.audiobooks.clone();
    let music_root = store.music.clone();
    store.work(move|db|{
        let book:String=match access {
            Access::Account(key)=>{
                user(db,&key)?;
                db.query_row("SELECT book FROM audio_chapters WHERE id=? AND available",[&chapter],|r|r.get(0)).optional()?.ok_or_else(missing)?
            }
            Access::Stream(stream_key)=>{
                let album:Option<String>=db.query_row("SELECT g.book FROM audio_grants g JOIN sessions s ON s.digest=g.session_digest WHERE g.stream=? AND g.expires>unixepoch() AND s.expires>unixepoch()",
                    [&stream_key],|r|r.get(0)).optional()?;
                match album{Some(book)=>book,None=>match group::stream_work(db,&stream_key,&chapter)? { Some(book)=>book,None=>crate::queue_player::stream_album(db,&stream_key,&chapter)?.ok_or_else(expired)?}}
            }
        };
        let (path,id,mime,size,stamp,music):(String,String,String,i64,i64,bool)=db.query_row("SELECT path,digest,mime,size,mtime_ns,is_music FROM audio_chapters WHERE id=? AND book=? AND available=1",
            params![chapter,book],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).optional()?.ok_or_else(missing)?;
        let root=if music {music_root} else {audio_root}.ok_or_else(missing)?;
        let real=root.join(path).canonicalize().map_err(|_|missing())?;
        if !real.starts_with(&root){return Err(missing())}
        let file=File::open(&real)?;
        let meta=file.metadata()?;
        if !meta.is_file() || meta.len()!=size as u64 || modified_ns(&meta)?!=stamp {return Err(Error::conflict("原音频已变化，请重新扫描对应目录"))}
        Ok(crate::audio_guide::Source{file,id,mime,size:size as u64,stamp,root,path:real})
    }).await
}
