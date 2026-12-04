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
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize, PartialEq)]
pub struct Member {
    video: String,
    label: String,
}
#[derive(Deserialize)]
pub struct Edit {
    title: String,
    members: Vec<Member>,
    // Revisions of the destination and each source group represented in the selection.
    expected: BTreeMap<String, i64>,
}

fn stale() -> Error {
    Error::conflict("版本分组已被更改，请关闭整理窗口、刷新后重试")
}
fn clean(value: &str, max: usize) -> bool {
    value == value.trim() && value.chars().count() <= max && !value.chars().any(char::is_control)
}
fn validate(id: &str, e: &Edit) -> Result<()> {
    if id.len() != 32 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(Error::bad("无效的版本组编号"));
    }
    if e.members.len() == 1 || e.members.len() > 100 || e.expected.len() > 101 {
        return Err(Error::bad("同一部影片可整理 2 至 100 个版本"));
    }
    if !e.members.is_empty() && (e.title.is_empty() || !clean(&e.title, 160)) {
        return Err(Error::bad("请输入 1 至 160 字的影片名"));
    }
    let mut unique = HashSet::new();
    for m in &e.members {
        if m.video.len() != 64 || !unique.insert(&m.video) || !clean(&m.label, 80) {
            return Err(Error::bad("版本不可重复，版本名限 80 字"));
        }
    }
    Ok(())
}

fn members(db: &Connection, id: &str) -> Result<Vec<Member>> {
    let mut q = db.prepare(
        "SELECT video,label FROM video_version_members WHERE group_id=? ORDER BY position",
    )?;
    Ok(q.query_map([id], |r| {
        Ok(Member {
            video: r.get(0)?,
            label: r.get(1)?,
        })
    })?
    .collect::<rusqlite::Result<_>>()?)
}

fn save(db: &Connection, id: &str, e: Edit) -> Result<Value> {
    validate(id, &e)?;
    let current: Option<(String, i64)> = db
        .query_row(
            "SELECT title,revision FROM video_version_groups WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((title, revision)) = &current {
        if title == &e.title && members(db, id)? == e.members {
            return Ok(json!({"id":id,"revision":revision}));
        }
    } else if e.members.is_empty() {
        return Ok(json!({"dissolved":true}));
    }
    let mut affected = BTreeMap::new();
    if let Some((_, revision)) = current {
        affected.insert(id.to_string(), revision);
    }
    for m in &e.members {
        let row: Option<(Option<String>, Option<i64>)> = db
            .query_row(
                "SELECT group_id,group_revision FROM video_editions v WHERE v.id=? AND
            (group_id IS NOT NULL OR EXISTS(SELECT 1 FROM video_files f WHERE f.video=v.id))",
                [&m.video],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match row {
            Some((Some(group), Some(rev))) => {
                affected.insert(group, rev);
            }
            Some((None, None)) => (),
            _ => return Err(Error::conflict("所选影片已移出当前库，请刷新")),
        }
    }
    if affected != e.expected {
        return Err(stale());
    }
    if e.members.is_empty() {
        db.execute("DELETE FROM video_version_groups WHERE id=?", [id])?;
        return Ok(json!({"dissolved":true}));
    }
    let revision = affected.get(id).unwrap_or(&0) + 1;
    db.execute("INSERT INTO video_version_groups VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title, revision=excluded.revision",params![id,e.title,revision])?;
    db.execute("DELETE FROM video_version_members WHERE group_id=?", [id])?;
    for (i, m) in e.members.iter().enumerate() {
        db.execute("INSERT INTO video_version_members(video,group_id,label,position) VALUES(?,?,?,?)
            ON CONFLICT(video) DO UPDATE SET group_id=excluded.group_id,label=excluded.label,position=excluded.position",
            params![m.video,id,m.label,i as i64])?;
    }
    for source in affected.keys().filter(|v| v.as_str() != id) {
        let count: i64 = db.query_row(
            "SELECT count(*) FROM video_version_members WHERE group_id=?",
            [source],
            |r| r.get(0),
        )?;
        if count < 2 {
            db.execute("DELETE FROM video_version_groups WHERE id=?", [source])?;
        } else {
            db.execute(
                "UPDATE video_version_groups SET revision=revision+1 WHERE id=?",
                [source],
            )?;
        }
    }
    Ok(json!({"id":id,"revision":revision}))
}

pub async fn edit(
    State(store): State<Store>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(e): Json<Edit>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            let result = save(&tx, &id, e)?;
            tx.commit()?;
            Ok(Json(result))
        })
        .await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Video,
    Series,
    Group,
}
#[derive(Deserialize)]
pub struct Favorite {
    scope: Scope,
    id: String,
    on: bool,
    revision: Option<i64>,
}

pub async fn favorite(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(f): Json<Favorite>,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=user(&tx,&key)?.id;
        let missing=||Error(StatusCode::NOT_FOUND,"影片或剧集不存在，请刷新".into());
        match f.scope {
            Scope::Video=>{
                if f.on {
                    if !tx.query_row("SELECT EXISTS(SELECT 1 FROM videos WHERE id=?)",[&f.id],|r|r.get::<_,bool>(0))?{return Err(missing())}
                    tx.execute("INSERT OR IGNORE INTO video_favorites VALUES(?,?)",params![uid,f.id])?;
                }else{tx.execute("DELETE FROM video_favorites WHERE user_id=? AND video=?",params![uid,f.id])?;}
            }
            Scope::Series=>{
                if f.on {
                    if !tx.query_row("SELECT EXISTS(SELECT 1 FROM video_editions WHERE series_key=? AND group_id IS NULL)",[&f.id],|r|r.get::<_,bool>(0))?{return Err(missing())}
                    tx.execute("INSERT OR IGNORE INTO video_series_favorites VALUES(?,?)",params![uid,f.id])?;
                }else{tx.execute("DELETE FROM video_series_favorites WHERE user_id=? AND series=?",params![uid,f.id])?;}
            }
            Scope::Group=>{
                let rev:Option<i64>=tx.query_row("SELECT revision FROM video_version_groups WHERE id=?",[&f.id],|r|r.get(0)).optional()?;
                if rev.is_none() || rev!=f.revision{return Err(stale())}
                if f.on {
                    tx.execute("INSERT OR IGNORE INTO video_favorites SELECT ?1,m.video FROM video_version_members m WHERE group_id=?2
                        AND NOT EXISTS(SELECT 1 FROM video_favorites f JOIN video_version_members n ON n.video=f.video WHERE f.user_id=?1 AND n.group_id=?2)
                        ORDER BY m.position LIMIT 1",params![uid,f.id])?;
                }else{
                    tx.execute("DELETE FROM video_favorites WHERE user_id=? AND video IN(SELECT video FROM video_version_members WHERE group_id=?)",params![uid,f.id])?;
                }
            }
        }
        tx.commit()?;Ok(StatusCode::NO_CONTENT)
    }).await
}
