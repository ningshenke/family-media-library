//! A title search narrows the picker, never the actual playback order.
//! Derive the ordinal from the same validated scope used to open the player.
use super::Scope;
use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Books,
    Videos,
    Spoken,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Search {
    scope: Scope,
    kind: Kind,
    q: String,
    page: u32,
}

impl Kind {
    fn catalog(&self) -> &'static str {
        match self {
            Self::Books => "books",
            Self::Videos => "videos",
            Self::Spoken => "audiobooks",
        }
    }
    // A chapter is the unit of selection, even though the saved position
    // belongs to its work. Ignore completed media that would restart at zero.
    fn saved(&self, db: &Connection, uid: i64) -> Result<HashMap<String, (i64, i64)>> {
        let sql = match self {
            Self::Books => {
                "SELECT book,updated_at,page+1 FROM progress
                WHERE user_id=? AND revision>0 AND updated_at IS NOT NULL"
            }
            Self::Videos => {
                "SELECT video,coalesce(saved_ms,p.updated_at*1000),position_ms
                FROM video_progress p LEFT JOIN video_resume_time USING(user_id,video)
                WHERE user_id=? AND position_ms>0 AND position_ms<duration_ms"
            }
            Self::Spoken => {
                "SELECT chapter,coalesce(saved_ms,p.updated_at*1000),position_ms
                FROM audio_progress p LEFT JOIN audio_resume_time USING(user_id,book)
                WHERE user_id=? AND position_ms>0 AND position_ms<duration_ms"
            }
        };
        Ok(db
            .prepare(sql)?
            .query_map([uid], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?
            .collect::<rusqlite::Result<_>>()?)
    }
}

pub(super) const PAGE: usize = 24;

impl Search {
    fn run(self, db: &Connection, uid: i64) -> Result<Value> {
        if self.q.chars().count() > 120 {
            return Err(Error::bad("起点搜索词过长"));
        }
        let start = (self.page as usize).saturating_mul(PAGE);
        let term = self.q.to_lowercase();
        let words: Vec<_> = term.split_whitespace().collect();
        let saved = self.kind.saved(db, uid)?;
        let mut count = 0usize;
        let mut total = 0;
        let mut rows = Vec::new();
        let mut latest = None;
        let mut recent = None;
        let mut collect = |item: super::Item,
                           _: usize,
                           r: &rusqlite::Row<'_>|
         -> rusqlite::Result<()> {
            if item.kind != self.kind.catalog() {
                return Ok(());
            }
            let index = count;
            count += 1;
            let title: String = r.get(2)?;
            let subtitle: String = r.get(4)?;
            let series = r
                .get::<_, Option<String>>(10)?
                .or(r.get(11)?)
                .unwrap_or_default();
            if !words.is_empty() {
                let text = format!("{series} {title} {subtitle}").to_lowercase();
                if !words.iter().all(|word| text.contains(word)) {
                    return Ok(());
                }
            }
            let mark = saved.get(&item.id);
            let newest = mark.is_some_and(|(time, _)| Some(*time) > latest);
            let include = (start..start.saturating_add(PAGE)).contains(&total);
            total += 1;
            if include || newest {
                let detail = if series.is_empty() || subtitle.contains(&series) {
                    subtitle
                } else if subtitle.is_empty() {
                    series
                } else {
                    format!("{series} · {subtitle}")
                };
                let row = json!({"index":index,"title":title,"detail":detail,"position":mark.map(|(_,pos)|pos)});
                if newest {
                    latest = mark.map(|(time, _)| *time);
                    recent = Some(row.clone());
                }
                if include {
                    rows.push(row);
                }
            }
            Ok(())
        };
        self.scope.visit(db, uid, &mut collect)?;
        Ok(json!({"pageSize":PAGE,"total":total,"recent":recent,"rows":rows}))
    }
}

pub async fn search(
    State(store): State<Store>,
    h: HeaderMap,
    Json(req): Json<Search>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            Ok(Json(req.run(&tx, uid)?))
        })
        .await
}
