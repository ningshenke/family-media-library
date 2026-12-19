use crate::{
    auth::{session, token, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub(crate) const LIMIT: usize = 2000;
pub(crate) struct List {
    id: String,
    name: String,
    pub revision: i64,
    pub tracks: Vec<String>,
    pub mode: String,
    shuffled: Option<Vec<String>>,
}
fn decode(raw: &str) -> Result<Vec<String>> {
    serde_json::from_str(raw).map_err(Error::internal)
}
fn encoded(ids: &[String]) -> Result<String> {
    serde_json::to_string(ids).map_err(Error::internal)
}
pub(crate) fn defaults(db: &Connection, uid: i64) -> Result<()> {
    db.execute("INSERT OR IGNORE INTO music_lists(owner,id,name) VALUES(?1,'favorites','我的收藏'),(?1,'queue','播放队列')",[uid])?;
    Ok(())
}
pub(crate) fn get(db: &Connection, uid: i64, id: &str) -> Result<List> {
    let row = db
        .query_row(
            "SELECT name,revision,tracks,mode,shuffled FROM music_lists WHERE owner=? AND id=?",
            params![uid, id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get(1)?,
                    r.get::<_, String>(2)?,
                    r.get(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| Error(StatusCode::NOT_FOUND, "找不到这个歌单".into()))?;
    Ok(List {
        id: id.into(),
        name: row.0,
        revision: row.1,
        tracks: decode(&row.2)?,
        mode: row.3,
        shuffled: row.4.as_deref().map(decode).transpose()?,
    })
}
impl List {
    pub fn playable_ids(&self, db: &Connection) -> Result<Vec<String>> {
        let mut q=db.prepare_cached("SELECT c.id FROM json_each(?) j JOIN audio_chapters c ON c.id=j.value WHERE c.is_music AND c.available ORDER BY j.key")?;
        Ok(q.query_map([encoded(self.ordered())?], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    }
    pub fn remove_track(&mut self, track: &str) {
        self.tracks.retain(|t| t != track);
        if let Some(order) = &mut self.shuffled {
            order.retain(|t| t != track);
        }
    }
    pub fn move_before(&mut self, track: &str, before: Option<&str>) {
        insert(&mut self.tracks, track, before);
        if let Some(order) = &mut self.shuffled {
            insert(order, track, before);
        }
    }
    pub fn put_next(&mut self, track: &str, current: Option<&str>) {
        if Some(track) == current {
            return;
        }
        for order in std::iter::once(&mut self.tracks).chain(self.shuffled.iter_mut()) {
            order.retain(|t| t != track);
            let at = order
                .iter()
                .position(|t| Some(t.as_str()) == current)
                .map_or(0, |n| n + 1);
            order.insert(at, track.to_owned());
        }
    }
    pub fn ordered(&self) -> &[String] {
        self.shuffled.as_deref().unwrap_or(&self.tracks)
    }
    pub fn rows(&self, db: &Connection) -> Result<Vec<Value>> {
        let mut q = db.prepare_cached(&format!(
            "{} SELECT c.id,c.title,c.book,c.album,c.mime,c.available,c.credit
            FROM json_each(?) j JOIN credits c ON c.id=j.value ORDER BY j.key",
            crate::music_artists::CREDITS
        ))?;
        Ok(q.query_map([encoded(self.ordered())?],|r| Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,
            "book":r.get::<_,String>(2)?,"album":r.get::<_,String>(3)?,"type":r.get::<_,String>(4)?,"available":r.get::<_,bool>(5)?,"artist":r.get::<_,String>(6)?})))?.collect::<rusqlite::Result<_>>()?)
    }
    fn detail(&self, db: &Connection) -> Result<Value> {
        Ok(
            json!({"id":self.id,"name":self.name,"mode":self.mode,"revision":self.revision,"tracks":self.rows(db)?}),
        )
    }
    pub fn store(&mut self, db: &Connection, uid: i64) -> Result<()> {
        if self.tracks.len() > LIMIT {
            return Err(Error::bad("每份歌单或队列最多 2000 首"));
        }
        self.revision += 1;
        db.execute("UPDATE music_lists SET tracks=?,mode=?,shuffled=?,revision=?,name=? WHERE owner=? AND id=?",
            params![encoded(&self.tracks)?,self.mode,self.shuffled.as_deref().map(encoded).transpose()?,self.revision,self.name,uid,self.id])?;
        Ok(())
    }
    pub fn set_mode(&mut self, db: &Connection, mode: &str, current: Option<&str>) -> Result<()> {
        if !matches!(mode, "order" | "shuffle" | "one" | "all") {
            return Err(Error::bad("未知的播放模式"));
        }
        self.mode = mode.into();
        self.shuffled = if mode == "shuffle" {
            let mut q = db.prepare("SELECT value FROM json_each(?) ORDER BY random()")?;
            let mut order = q
                .query_map([encoded(&self.tracks)?], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            if let Some(pos) = order.iter().position(|t| Some(t.as_str()) == current) {
                order.swap(0, pos);
            }
            Some(order)
        } else {
            None
        };
        Ok(())
    }
    pub fn replace(
        &mut self,
        db: &Connection,
        ids: Vec<String>,
        first: Option<&str>,
    ) -> Result<()> {
        self.tracks = ids;
        let mode = self.mode.clone();
        self.set_mode(db, &mode, first)
    }
}
fn name(text: &str) -> Result<&str> {
    let s = text.trim();
    if s.is_empty() || s.chars().count() > 80 || s.chars().any(char::is_control) {
        return Err(Error::bad("歌单名需为 1 到 80 个可见字符"));
    }
    Ok(s)
}
#[derive(Deserialize)]
pub struct New {
    name: String,
}
pub(crate) fn create_list(db: &Connection, uid: i64, label: &str) -> Result<List> {
    let id = token();
    db.execute(
        "INSERT INTO music_lists(owner,id,name) VALUES(?,?,?)",
        params![uid, id, name(label)?],
    )?;
    get(db, uid, &id)
}
pub async fn create(
    State(store): State<Store>,
    h: HeaderMap,
    Json(v): Json<New>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            let detail = create_list(&tx, uid, &v.name)?.detail(&tx)?;
            tx.commit()?;
            Ok(Json(detail))
        })
        .await
}
pub async fn catalog(State(store): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move|db|{
        let uid=user(db,&key)?.id;defaults(db,uid)?;
        crate::file_organizer::browse(db,uid)?;
        let mut q=db.prepare("SELECT id,name,
            (SELECT count(*) FROM json_each(l.tracks) t JOIN audio_chapters c ON c.id=t.value),
            revision FROM music_lists l WHERE owner=? ORDER BY CASE id WHEN 'queue' THEN 0 WHEN 'favorites' THEN 1 ELSE 2 END,name,id")?;
        let lists=q.query_map([uid],|r|Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"count":r.get::<_,i64>(2)?,"revision":r.get::<_,i64>(3)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let favorites = db.prepare("SELECT c.id FROM music_lists l, json_each(l.tracks) t
            JOIN audio_chapters c ON c.id=t.value WHERE l.owner=? AND l.id='favorites' ORDER BY t.key")?
            .query_map([uid],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(json!({"lists":lists,"favorites":favorites})))
    }).await
}
pub async fn detail(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            defaults(db, uid)?;
            crate::file_organizer::browse(db, uid)?;
            Ok(Json(get(db, uid, &id)?.detail(db)?))
        })
        .await
}
#[derive(Deserialize)]
pub struct Edit {
    revision: i64,
    #[serde(flatten)]
    op: Operation,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Operation {
    Add {
        track: String,
    },
    Next {
        track: String,
    },
    Remove {
        track: String,
    },
    Move {
        track: String,
        before: Option<String>,
    },
    Mode {
        mode: String,
    },
    Rename {
        name: String,
    },
    Delete,
}
fn insert(order: &mut Vec<String>, track: &str, before: Option<&str>) {
    if Some(track) == before {
        return;
    }
    order.retain(|t| t != track);
    let at = order
        .iter()
        .position(|t| Some(t.as_str()) == before)
        .unwrap_or(order.len());
    order.insert(at, track.into());
}
pub async fn edit(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(v): Json<Edit>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            defaults(&tx, uid)?;
            let mut list = get(&tx, uid, &id)?;
            if v.revision != list.revision {
                return Err(Error::conflict("歌单或队列已在另一端更改，请刷新后重试"));
            }
            let current = crate::queue_player::position(&tx, uid)?["chapter"]
                .as_str()
                .map(str::to_owned);
            match v.op {
                Operation::Add { ref track } | Operation::Next { ref track } => {
                    if !tx
                        .prepare_cached(
                            "SELECT 1 FROM audio_chapters WHERE id=? AND is_music AND available",
                        )?
                        .exists([track])?
                    {
                        return Err(Error::bad("歌曲暂不可用"));
                    }
                    if matches!(v.op, Operation::Next { .. }) {
                        if id != "queue" {
                            return Err(Error::bad("仅播放队列支持下一首播放"));
                        }
                        list.put_next(track, current.as_deref());
                    } else if !list.tracks.contains(track) {
                        list.tracks.push(track.clone());
                        if let Some(order) = &mut list.shuffled {
                            order.push(track.clone())
                        }
                    }
                }
                Operation::Remove { track } => {
                    list.remove_track(&track);
                }
                Operation::Move { track, before } => {
                    if !list.tracks.contains(&track)
                        || before.as_ref().is_some_and(|t| !list.tracks.contains(t))
                    {
                        return Err(Error::bad("曲目已不在歌单中"));
                    }
                    list.move_before(&track, before.as_deref());
                }
                Operation::Mode { mode } if id == "queue" => {
                    list.set_mode(&tx, &mode, current.as_deref())?
                }
                Operation::Rename { name: label } if id != "queue" && id != "favorites" => {
                    list.name = name(&label)?.to_owned()
                }
                Operation::Delete if id != "queue" && id != "favorites" => {
                    tx.execute(
                        "DELETE FROM music_lists WHERE owner=? AND id=?",
                        params![uid, id],
                    )?;
                    tx.commit()?;
                    return Ok(Json(json!({"deleted":true})));
                }
                _ => return Err(Error::bad("此歌单不支持该操作")),
            }
            list.store(&tx, uid)?;
            // Filter the response after persisting the complete playlist.
            crate::file_organizer::browse(&tx, uid)?;
            let state = list.detail(&tx)?;
            tx.commit()?;
            Ok(Json(state))
        })
        .await
}
