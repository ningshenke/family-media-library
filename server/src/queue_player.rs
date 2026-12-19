use crate::{
    auth::{digest, session, token, user},
    db::{Error, Result, Store},
    music_lists,
};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

fn unavailable() -> Error {
    Error(StatusCode::NOT_FOUND, "队列没有可播放的歌曲".into())
}
fn changed() -> Error {
    Error::conflict("另一端已更新播放位置，请重新打开队列")
}
fn actor(db: &Connection, key: &str) -> Result<i64> {
    db.query_row("SELECT s.user_id FROM queue_grants g JOIN sessions s ON g.session=s.digest WHERE g.control=? AND g.expires>unixepoch() AND s.expires>unixepoch()",[key],|r|r.get(0))
        .optional()?.ok_or_else(||Error(StatusCode::UNAUTHORIZED,"队列授权已结束，请重新打开".into()))
}
pub(crate) fn position(db: &Connection, uid: i64) -> Result<Value> {
    Ok(db.query_row("SELECT chapter,position_ms,duration_ms,revision FROM queue_positions WHERE owner=?",[uid],|r|Ok(json!({
        "chapter":r.get::<_,Option<String>>(0)?,"positionMs":r.get::<_,i64>(1)?,"durationMs":r.get::<_,i64>(2)?,"revision":r.get::<_,i64>(3)?}))).optional()?.unwrap_or(json!({"chapter":null,"positionMs":0,"durationMs":0,"revision":0})))
}
fn write(db: &Connection, uid: i64, chapter: &str, ms: i64, duration: i64) -> Result<Value> {
    db.execute("INSERT INTO queue_positions VALUES(?,?,?,?,1) ON CONFLICT(owner) DO UPDATE SET chapter=excluded.chapter,position_ms=excluded.position_ms,duration_ms=excluded.duration_ms,revision=revision+1",params![uid,chapter,ms,duration])?;
    position(db, uid)
}
fn grant(db: &Connection, key: &str, revision: i64) -> Result<Value> {
    let picker = token();
    let editor = editor_for(&digest(picker.as_bytes()));
    let control = playback_control(&digest(editor.as_bytes()));
    let stream = token();
    let recovery = token();
    db.execute("DELETE FROM queue_grants WHERE recover_until<=unixepoch() OR control IN(SELECT control FROM queue_grants WHERE session=? ORDER BY rowid DESC LIMIT -1 OFFSET 31)",[key])?;
    db.execute("INSERT INTO queue_grants(control,stream,recovery,session,expires,recover_until,last_revision) VALUES(?,?,?,?,unixepoch()+28800,unixepoch()+604800,?)",
        params![digest(control.as_bytes()),digest(stream.as_bytes()),recovery,key,revision])?;
    Ok(
        json!({"control":control,"stream":stream,"recovery":recovery,"queue":true,"queueEditor":editor,"playlistPicker":picker}),
    )
}
#[derive(Deserialize, Default)]
pub struct Start {
    organizer: Option<crate::file_organizer::playback::Music>,
    artist: Option<crate::music_artists::Selection>,
    songs: Option<crate::music_artists::SongSelection>,
    album: Option<String>,
    list: Option<String>,
    track: Option<String>,
    revision: Option<i64>,
}
pub async fn open(
    State(store): State<Store>,
    h: HeaderMap,
    Json(v): Json<Start>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;let uid=user(&tx,&key)?.id;
        music_lists::defaults(&tx,uid)?;let mut list=music_lists::get(&tx,uid,"queue")?;
        let old=position(&tx,uid)?;
        let mut wanted=v.track.clone();let mut offset=0;let mut duration=0;
        if [v.organizer.is_some(),v.songs.is_some(),v.artist.is_some(),v.album.is_some(),v.list.is_some()].into_iter().filter(|x| *x).count()>1{
            return Err(Error::bad("只能选择一种队列来源"))
        }
        if let Some(organized)=v.organizer {
            let tracks=organized.tracks(&tx,uid,list.revision)?;
            list.set_mode(&tx,"order",None)?;
            list.replace(&tx,tracks,wanted.as_deref())?;
            list.store(&tx,uid)?;
        }else if let Some(songs)=v.songs{
            let ids=songs.ids(&tx)?;
            list.replace(&tx,ids,wanted.as_deref())?;list.store(&tx,uid)?;
        }else if let Some(artist)=v.artist{
            let ids=artist.ids(&tx)?;
            list.replace(&tx,ids,wanted.as_deref())?;list.store(&tx,uid)?;
        }else if let Some(album)=v.album{
            let mut q=tx.prepare("SELECT id FROM audio_chapters WHERE book=? AND is_music AND available ORDER BY ordinal,id")?;
            let ids=q.query_map([&album],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            let saved=tx.query_row("SELECT chapter,position_ms,duration_ms FROM audio_progress WHERE user_id=? AND book=?",params![uid,album],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?))).optional()?;
            if let Some((track,ms,len))=saved && ids.contains(&track) && wanted.as_ref().is_none_or(|t|*t==track){
                if ms<len{wanted=Some(track);offset=ms;duration=len}
                else if wanted.is_none(){wanted=ids.iter().position(|t|*t==track).and_then(|i|ids.get(i+1)).cloned()}
            }
            list.replace(&tx,ids,wanted.as_deref())?;list.store(&tx,uid)?;
        }else if let Some(source)=v.list{
            let source=music_lists::get(&tx,uid,&source)?;
            if v.revision.is_some_and(|r|r!=source.revision){return Err(Error::conflict("歌单内容已更新，请刷新"))}
            list.replace(&tx,source.ordered().to_vec(),wanted.as_deref())?;list.store(&tx,uid)?;
        }else if wanted.is_none(){
            wanted=old["chapter"].as_str().map(str::to_owned);
            offset=old["positionMs"].as_i64().unwrap_or(0);duration=old["durationMs"].as_i64().unwrap_or(0);
        }
        let rows=list.rows(&tx)?.into_iter().filter(|r|r["available"]==true).collect::<Vec<_>>();
        let index=rows.iter().position(|r|r["id"].as_str()==wanted.as_deref());
        if v.track.is_some() && index.is_none(){return Err(unavailable())}
        if index.is_none(){offset=0;duration=0}
        let mut i=index.unwrap_or(0);
        if duration>0 && duration==offset{
            i=match list.mode.as_str(){"one"=>i,"all"=>(i+1)%rows.len().max(1),_ if i+1<rows.len()=>i+1,_=>0};
            offset=0;duration=0;
        }
        let first=rows.get(i).and_then(|r|r["id"].as_str()).ok_or_else(unavailable)?;
        let saved=write(&tx,uid,first,offset,duration)?;
        let result=grant(&tx,&key,saved["revision"].as_i64().unwrap())?;
        tx.commit()?;Ok(Json(result))
    }).await
}
pub(crate) fn recover(db: &Connection, key: &str, uid: i64, id: &str) -> Result<Option<Value>> {
    let old=db.query_row("SELECT last_revision,recover_until FROM queue_grants WHERE recovery=? AND session=? AND recover_until>unixepoch()",params![id,key],|r| Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?))).optional()?;
    let Some((revision, until)) = old else {
        return Ok(None);
    };
    let pos = position(db, uid)?;
    if pos["revision"]!=revision || !db.prepare_cached("SELECT 1 FROM music_lists l,json_each(l.tracks) j JOIN audio_chapters c ON c.id=j.value WHERE l.owner=? AND l.id='queue' AND c.id=? AND c.available")?.exists(params![uid,pos["chapter"].as_str()])?{return Err(changed())}
    let mut revision = revision;
    if pos["durationMs"].as_i64().is_some_and(|d| d > 0) && pos["positionMs"] == pos["durationMs"] {
        let list = music_lists::get(db, uid, "queue")?;
        let rows = list
            .rows(db)?
            .into_iter()
            .filter(|r| r["available"] == true)
            .collect::<Vec<_>>();
        let index = rows
            .iter()
            .position(|r| r["id"] == pos["chapter"])
            .ok_or_else(changed)?;
        let next = match list.mode.as_str() {
            "one" => index,
            "all" => (index + 1) % rows.len(),
            _ if index + 1 < rows.len() => index + 1,
            _ => return Err(Error::conflict("播放队列已结束，可从音乐库重新播放")),
        };
        revision = write(
            db,
            uid,
            rows[next]["id"].as_str().ok_or_else(changed)?,
            0,
            0,
        )?["revision"]
            .as_i64()
            .ok_or_else(changed)?;
    }
    let mut result = grant(db, key, revision)?;
    db.execute(
        "UPDATE queue_grants SET recover_until=? WHERE recovery=?",
        params![until, result["recovery"].as_str()],
    )?;
    result["revision"] = json!(revision);
    Ok(Some(result))
}
#[derive(Deserialize)]
pub struct Since {
    since: Option<i64>,
}
pub async fn plan(
    State(store): State<Store>,
    h: HeaderMap,
    Query(q): Query<Since>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move|db|{
        let tx=db.transaction()?;let uid=actor(&tx,&key)?;let list=music_lists::get(&tx,uid,"queue")?;
        if Some(list.revision)==q.since{return Ok(Json(json!({"unchanged":true})))}
        let chapters=list.rows(&tx)?.into_iter().filter(|r|r["available"]==true).collect::<Vec<_>>();
        let pos=position(&tx,uid)?;
        let rate=tx.query_row("SELECT percent FROM audio_rates WHERE user_id=? AND music=1",[uid],|r|r.get::<_,i64>(0)).optional()?.unwrap_or(100);
        Ok(Json(json!({"id":"queue","title":"播放队列","kind":"music","queue":true,"mode":list.mode,"listRevision":list.revision,"activityVersion":1,"ratePercent":rate,"chapters":chapters,"progress":pos,"playFrom":pos})))
    }).await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    chapter: String,
    position_ms: i64,
    duration_ms: i64,
    revision: i64,
}
pub async fn save(
    State(store): State<Store>,
    h: HeaderMap,
    Json(v): Json<Point>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;let uid=actor(&tx,&key)?;
        if !(1..=9_007_199_254_740_991).contains(&v.duration_ms)||!(0..=v.duration_ms).contains(&v.position_ms){return Err(Error::bad("歌曲位置超出时长"))}
        let old=position(&tx,uid)?;
        let last:Option<i64>=tx.query_row("SELECT last_revision FROM queue_grants WHERE control=?",[&key],|r|r.get(0))?;
        if old["revision"]!=v.revision || last!=Some(v.revision){
            if last==old["revision"].as_i64() && v.revision.checked_add(1)==last && old["chapter"]==v.chapter && old["durationMs"]==v.duration_ms && old["positionMs"]==v.position_ms{return Ok(Json(old))}
            return Err(changed())
        }
        let book=tx.query_row("SELECT c.book FROM music_lists l,json_each(l.tracks) j JOIN audio_chapters c ON c.id=j.value WHERE l.id='queue' AND l.owner=? AND c.id=? AND c.is_music AND c.available",params![uid,v.chapter],|r|r.get::<_,String>(0)).optional()?;
        let Some(book)=book else{return Ok(Json(old))};
        let pos=write(&tx,uid,&v.chapter,v.position_ms,v.duration_ms)?;
        tx.execute("INSERT INTO audio_progress VALUES(?,?,?,?,?,1,unixepoch()) ON CONFLICT(user_id,book) DO UPDATE SET chapter=excluded.chapter,position_ms=excluded.position_ms,duration_ms=excluded.duration_ms,revision=revision+1,updated_at=excluded.updated_at",params![uid,book,v.chapter,v.position_ms,v.duration_ms])?;
        tx.execute("UPDATE queue_grants SET last_revision=?,recover_until=unixepoch()+604800 WHERE control=?",params![pos["revision"].as_i64(),key])?;
        crate::audiobooks::group::invalidate(&tx,uid,None)?;
        tx.execute("UPDATE audio_recovery SET revision=NULL WHERE session_digest IN(SELECT digest FROM sessions WHERE user_id=?)",[uid])?;
        tx.commit()?;Ok(Json(pos))
    }).await
}
pub(crate) fn stream_album(db: &Connection, stream: &str, chapter: &str) -> Result<Option<String>> {
    Ok(db.query_row("SELECT c.book FROM queue_grants g JOIN sessions s ON s.digest=g.session JOIN music_lists l ON l.owner=s.user_id AND l.id='queue' JOIN json_each(l.tracks) j JOIN audio_chapters c ON c.id=j.value WHERE g.stream=? AND g.expires>unixepoch() AND s.expires>unixepoch() AND c.id=? AND c.available AND c.is_music",params![stream,chapter],|r|r.get(0)).optional()?)
}
// A queue editor is issued only when opening/recovering a signed-in queue.
// A playback-only client cannot derive it from a control or streaming token.
fn playback_control(editor_hash: &str) -> String {
    digest(format!("queue-playback-v1:{editor_hash}").as_bytes())
}

// A player may choose a personal playlist for a track in this live queue.
// Older queue editors and stream-only grants cannot recover this credential.
fn editor_for(picker_hash: &str) -> String {
    digest(format!("playlist-picker-v1:{picker_hash}").as_bytes())
}

#[derive(Deserialize)]
pub struct Destination {
    revision: i64,
    track: String,
    #[serde(flatten)]
    action: SaveTo,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum SaveTo {
    Choices,
    Create { name: String },
    Add { list: String, version: i64 },
}

fn editor_session(
    db: &Connection,
    key: &str,
    revision: i64,
) -> Result<(i64, music_lists::List, Value)> {
    let uid = actor(db, key)?;
    let list = music_lists::get(db, uid, "queue")?;
    if list.revision != revision {
        return Err(Error::conflict("队列已经变化，请重新选择曲目"));
    }
    let pos = position(db, uid)?;
    let last: Option<i64> = db.query_row(
        "SELECT last_revision FROM queue_grants WHERE control=?",
        [key],
        |r| r.get(0),
    )?;
    if last != pos["revision"].as_i64() {
        return Err(changed());
    }
    Ok((uid, list, pos))
}

pub async fn playlists(
    State(store): State<Store>,
    h: HeaderMap,
    Json(v): Json<Destination>,
) -> Result<Json<Value>> {
    let editor = editor_for(&session(&h)?);
    let key = digest(playback_control(&digest(editor.as_bytes())).as_bytes());
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (uid,queue,_)=editor_session(&tx,&key,v.revision)?;
        if !queue.playable_ids(&tx)?.contains(&v.track){
            return Err(Error::conflict("歌曲不在当前队列中"));
        }
        let mut list=match v.action {
            SaveTo::Choices=>{
                let mut q=tx.prepare("SELECT id,name,revision,json_array_length(tracks),
                    EXISTS(SELECT 1 FROM json_each(tracks) WHERE value=?2)
                    FROM music_lists WHERE owner=?1 AND id NOT IN ('queue','favorites')
                    ORDER BY name COLLATE NOCASE,id")?;
                let lists=q.query_map(params![uid,v.track],|r| Ok(json!({
                    "id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"version":r.get::<_,i64>(2)?,
                    "count":r.get::<_,u32>(3)?,"included":r.get::<_,bool>(4)?
                })))?.collect::<rusqlite::Result<Vec<_>>>()?;
                return Ok(Json(json!({"lists":lists})))
            }
            SaveTo::Create{name}=>music_lists::create_list(&tx,uid,&name)?,
            SaveTo::Add{list,version}=>{
                if matches!(list.as_str(),"queue"|"favorites"){return Err(Error::bad("请选择个人歌单"))}
                let target=music_lists::get(&tx,uid,&list)?;
                if target.revision!=version{return Err(Error::conflict("歌单内容已更新，请重新选择"))}
                target
            }
        };
        if !list.tracks.contains(&v.track) {
            list.tracks.push(v.track);
            list.store(&tx,uid)?;
        }
        tx.commit()?;
        Ok(Json(json!({"saved":true})))
    }).await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum QueueAction {
    Inspect,
    Next,
    Up,
    Down,
    Remove,
    Favorite,
    Unfavorite,
}

#[derive(Deserialize)]
pub struct QueueEdit {
    revision: i64,
    track: String,
    current: String,
    op: QueueAction,
}

pub async fn edit(
    State(store): State<Store>,
    h: HeaderMap,
    Json(v): Json<QueueEdit>,
) -> Result<Json<Value>> {
    let key = digest(playback_control(&session(&h)?).as_bytes());
    store.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (uid,mut list,pos)=editor_session(&tx,&key,v.revision)?;
        let stale = || Error::conflict("队列已经变化，请重新选择曲目");

        // The player sees only playable entries. Use this order for neighbors,
        // while keeping unavailable originals in the collection.
        let tracks = list.playable_ids(&tx)?;
        let index = tracks.iter().position(|t| t == &v.track).ok_or_else(stale)?;
        let current = tracks.iter().position(|t| t == &v.current).ok_or_else(stale)?;
        let mut favorites = music_lists::get(&tx, uid, "favorites")?;
        let mut favorite = favorites.tracks.contains(&v.track);
        let mut replacement = None;
        match v.op {
            QueueAction::Inspect => {}
            QueueAction::Favorite | QueueAction::Unfavorite => {
                let wanted = matches!(v.op, QueueAction::Favorite);
                if favorite != wanted {
                    if wanted { favorites.tracks.push(v.track.clone()); }
                    else { favorites.remove_track(&v.track); }
                    favorites.store(&tx, uid)?;
                    favorite = wanted;
                }
            }
            QueueAction::Remove => {
                list.remove_track(&v.track);
                list.store(&tx, uid)?;
                if pos["chapter"] == v.track {
                    let next = tracks.get(index+1).or_else(|| {
                        if tracks.len() <= 1 { None }
                        else if list.mode == "all" { tracks.first() }
                        else { tracks.get(index-1) }
                    });
                    // Commit the successor together with the queue so a paused
                    // client can exit immediately and still recover that item.
                    tx.execute("UPDATE queue_positions SET chapter=?,position_ms=0,duration_ms=0,revision=revision+1 WHERE owner=?",params![next,uid])?;
                    let updated = position(&tx,uid)?;
                    tx.execute("UPDATE queue_grants SET last_revision=? WHERE control=?",params![updated["revision"].as_i64(),key])?;
                    replacement=Some(updated);
                }
            }
            QueueAction::Next | QueueAction::Up | QueueAction::Down => {
                match v.op {
                    QueueAction::Next if index!=current => list.put_next(&v.track,Some(&v.current)),
                    QueueAction::Up if index>0 => list.move_before(&v.track,Some(&tracks[index-1])),
                    QueueAction::Down if index+1<tracks.len() => list.move_before(&v.track,tracks.get(index+2).map(String::as_str)),
                    _ => return Err(Error::bad("曲目已经在边界或正在播放")),
                }
                list.store(&tx,uid)?;
            }
        }
        tx.commit()?;
        Ok(Json(json!({"revision":list.revision,"favorite":favorite,"replacement":replacement})))
    }).await
}

#[derive(Deserialize)]
pub struct Mode {
    mode: String,
    revision: i64,
}
pub async fn mode(
    State(store): State<Store>,
    h: HeaderMap,
    Json(v): Json<Mode>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = actor(&tx, &key)?;
            let mut list = music_lists::get(&tx, uid, "queue")?;
            if list.revision != v.revision {
                return Err(Error::conflict("播放队列已更改，请重试"));
            }
            list.set_mode(&tx, &v.mode, position(&tx, uid)?["chapter"].as_str())?;
            list.store(&tx, uid)?;
            tx.commit()?;
            Ok(Json(json!({"revision":list.revision})))
        })
        .await
}
#[derive(Deserialize)]
pub struct Rate {
    percent: i64,
}
pub async fn rate(
    State(store): State<Store>,
    h: HeaderMap,
    Json(v): Json<Rate>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;let uid=actor(&tx,&key)?;
        if !matches!(v.percent,50|75|100|125|150|175|200|250|300){return Err(Error::bad("不支持的倍速"))}
        tx.execute("INSERT INTO audio_rates VALUES(?,1,?) ON CONFLICT(user_id,music) DO UPDATE SET percent=excluded.percent",params![uid,v.percent])?;
        tx.commit()?;Ok(Json(json!({"ratePercent":v.percent})))
    }).await
}
#[derive(Deserialize)]
pub struct Timing {
    chapter: String,
    #[serde(flatten)]
    batch: crate::activity::AudioBatch,
}
pub async fn activity(
    State(store): State<Store>,
    h: HeaderMap,
    Json(v): Json<Timing>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;let uid=actor(&tx,&key)?;
        let book=tx.query_row("SELECT c.book FROM music_lists l,json_each(l.tracks) j JOIN audio_chapters c ON c.id=j.value WHERE l.owner=? AND l.id='queue' AND c.id=? AND c.is_music",params![uid,v.chapter],|r|r.get::<_,String>(0)).optional()?;
        if let Some(book)=book{crate::activity::music_time(&tx,uid,&book,v.batch)?;}
        tx.commit()?;Ok(Json(json!({"saved":true})))
    }).await
}
