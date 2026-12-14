//! Private resume preferences. Source progress, shelf and history stay untouched.
use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Default, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Layout {
    order: Vec<String>,
    pinned: Vec<String>,
    hidden: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    owner: String,
    revision: String,
    layout: Layout,
}

impl Layout {
    pub(crate) fn tracked(&self) -> impl Iterator<Item = &str> {
        self.pinned.iter().chain(&self.hidden).map(String::as_str)
    }

    pub(crate) fn reading_priority(&self) -> Result<(String, String)> {
        let ids = |list: &[String]| {
            serde_json::to_string(
                &list
                    .iter()
                    .filter_map(|k| k.strip_prefix("books/"))
                    .collect::<Vec<_>>(),
            )
            .map_err(Error::internal)
        };
        Ok((ids(&self.pinned)?, ids(&self.hidden)?))
    }

    fn validate(&self, db: &Connection, uid: i64, old: &Self) -> Result<()> {
        let kinds = ["books", "videos", "music", "headset"];
        if !(self.order.is_empty()
            || (self.order.len() == kinds.len()
                && kinds
                    .iter()
                    .all(|kind| self.order.iter().any(|entry| entry == kind))))
        {
            return Err(Error::bad("请检查首页类别顺序。"));
        }
        let books = self
            .pinned
            .iter()
            .filter(|key| key.starts_with("books/"))
            .count();
        if books > 8 || self.pinned.len() - books > 3 || self.hidden.len() > 200 {
            return Err(Error::bad(
                "最多置顶 8 部读物和 3 部影音作品，可隐藏 200 部作品。",
            ));
        }
        let mut seen = HashSet::new();
        for key in self.tracked() {
            if !seen.insert(key) || key.len() > 300 || key.chars().any(char::is_control) {
                return Err(Error::bad("首页作品重复或标识无效。"));
            }
            // A temporarily unavailable work must not prevent restoring others.
            if old.tracked().any(|item| item == key) {
                continue;
            }
            let Some((kind, id)) = key.split_once('/') else {
                return Err(Error::bad("无效的作品标识。"));
            };
            let query=match kind {
                "books"=>"SELECT 1 FROM progress p WHERE p.user_id=?1 AND p.book=?2
                  AND EXISTS(SELECT 1 FROM book_access WHERE book=p.book AND owner IN (0,?1))",
                "music"|"headset"=>"SELECT 1 FROM audio_progress p JOIN audio_chapters c ON c.id=p.chapter
                  AND c.book=p.book WHERE p.user_id=?1 AND p.book=?2 AND c.is_music=(?3='music')",
                "file"|"film"|"series"=>"SELECT 1 FROM watch_history h JOIN video_editions v ON v.id=h.video
                  WHERE h.user_id=?1 AND CASE WHEN v.group_id IS NOT NULL THEN 'film/'||v.group_id
                  WHEN v.series_key IS NOT NULL THEN 'series/'||v.series_key ELSE 'file/'||v.id END=?3||'/'||?2",
                _=>return Err(Error::bad("不支持的首页类别。")),
            };
            let mut stmt = db.prepare_cached(query)?;
            let found = if kind == "books" {
                stmt.exists(params![uid, id])?
            } else {
                stmt.exists(params![uid, id, kind])?
            };
            if !found {
                return Err(Error::bad("找不到当前账号的这条使用记录，请重新打开首页。"));
            }
        }
        Ok(())
    }
}

pub(crate) fn load(db: &Connection, uid: i64) -> Result<(String, Layout)> {
    let row: Option<(String, String)> = db
        .query_row(
            "SELECT revision,layout FROM home_layouts WHERE user_id=?",
            [uid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        Some((revision, raw)) => Ok((
            revision,
            serde_json::from_str(&raw).map_err(Error::internal)?,
        )),
        None => Ok(Default::default()),
    }
}

fn snapshot(db: &Connection, uid: i64) -> Result<Json<Value>> {
    let (revision, layout) = load(db, uid)?;
    Ok(Json(
        json!({"owner":crate::auth::preference_owner(db,uid)?,"revision":revision,"layout":layout}),
    ))
}

pub async fn get(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db| snapshot(db, user(db, &key)?.id)).await
}

pub async fn save(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(change): Json<Change>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=user(&tx,&key)?.id;
        if crate::auth::preference_owner(&tx,uid)?!=change.owner {
            return Err(Error::conflict("家庭库或账号已切换，请重新登录。"));
        }
        let (revision,old)=load(&tx,uid)?;
        if old!=change.layout {
            if revision!=change.revision{
                return Err(Error::conflict("另一台设备已整理过首页。请载入最新设置后再修改。"));
            }
            change.layout.validate(&tx,uid,&old)?;
            tx.execute("INSERT INTO home_layouts(user_id,revision,layout) VALUES(?,lower(hex(randomblob(16))),?)
                ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision,layout=excluded.layout",
                params![uid,serde_json::to_string(&change.layout).map_err(Error::internal)?])?;
        }
        let saved=snapshot(&tx,uid)?;
        tx.commit()?;
        Ok(saved)
    }).await
}
