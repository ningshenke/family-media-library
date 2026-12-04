use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

#[derive(Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
struct Fields {
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    date: Option<String>,
}

impl Fields {
    fn normalized(mut self) -> Result<Self> {
        for (field, max) in [
            (&mut self.title, 480),
            (&mut self.artist, 480),
            (&mut self.album, 480),
            (&mut self.date, 40),
        ] {
            if let Some(text) = field.take() {
                let text = text.trim();
                if text.chars().count() > max || text.chars().any(char::is_control) {
                    return Err(Error::bad("曲目字段过长或包含控制字符"));
                }
                if !text.is_empty() {
                    *field = Some(text.to_owned());
                }
            }
        }
        Ok(self)
    }
}

pub(crate) fn mbid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

#[derive(Serialize)]
pub struct Record {
    original: Fields,
    fields: Fields,
    recording: Option<String>,
    release: Option<String>,
    revision: i64,
}

fn record(db: &Connection, id: &str) -> Result<Record> {
    db.query_row(
        "SELECT c.title,json_extract(t.tags,'$.artist'),b.title,m.fields,m.recording,m.release,coalesce(m.revision,0)
         FROM audio_chapters c JOIN audio_books b ON b.id=c.book
         LEFT JOIN music_tags t ON t.chapter=c.id LEFT JOIN music_corrections m ON m.chapter=c.id
         WHERE c.id=? AND c.is_music AND c.available",[id],|row|{
            let raw:Option<String>=row.get(3)?;
            Ok(Record{original:Fields{title:row.get(0)?,artist:row.get(1)?,album:row.get(2)?,date:None},
                fields:raw.map(crate::metadata::decode).transpose()?.unwrap_or_default(),
                recording:row.get(4)?,release:row.get(5)?,revision:row.get(6)?})
        }).optional()?.ok_or_else(||Error(StatusCode::NOT_FOUND,"曲目暂不在音乐库中".into()))
}

pub async fn get(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<Json<Record>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            user(db, &key)?;
            record(db, &id).map(Json)
        })
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    original: Fields,
    fields: Fields,
    recording: Option<String>,
    release: Option<String>,
    revision: i64,
}

pub async fn save(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(edit): Json<Edit>,
) -> Result<Json<Record>> {
    let key = session(&h)?;
    store.work(move |db| save_edit(db, &key, &id, edit)).await
}

fn save_edit(db: &mut Connection, key: &str, id: &str, edit: Edit) -> Result<Json<Record>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    user(&tx, key)?.require_admin()?;
    let old = record(&tx, id)?;
    let fields = edit.fields.normalized()?;
    if [&edit.recording, &edit.release]
        .into_iter()
        .flatten()
        .any(|s| !mbid(s))
        || (edit.release.is_some() && edit.recording.is_none())
    {
        return Err(Error::bad("音乐资料的参考条目无效"));
    }
    if edit.original != old.original || !(0..=old.revision).contains(&edit.revision) {
        return Err(Error::conflict(
            "入库资料或修订号已变化，请重新打开曲目资料后核对",
        ));
    }
    if fields == old.fields && edit.recording == old.recording && edit.release == old.release {
        return Ok(Json(old));
    }
    if edit.revision != old.revision {
        return Err(Error::conflict(
            "另一处已修改曲目资料，请重新打开核对后保存",
        ));
    }
    let raw = serde_json::to_string(&fields).map_err(Error::internal)?;
    tx.execute("INSERT INTO music_corrections(chapter,fields,recording,release,revision) VALUES(?,?,?,?,1)
        ON CONFLICT(chapter) DO UPDATE SET fields=excluded.fields,recording=excluded.recording,release=excluded.release,revision=revision+1",
        params![id,raw,edit.recording,edit.release])?;
    let saved = record(&tx, id)?;
    tx.commit()?;
    Ok(Json(saved))
}
