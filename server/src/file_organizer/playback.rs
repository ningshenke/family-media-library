//! Preview an ordered file selection without starting a player or changing a
//! queue. Rebuild the same selection at queue commit and at every video change.
pub(crate) mod reading;
pub(crate) mod starts;
use super::{Item, View, group_type, page_rows, prepare_view};
use crate::{
    auth::{preference_owner, session, user},
    db::{Error, Result, Store},
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Scope {
    view: View,
    owner: String,
    snapshot: String,
    // An inclusion list is a set: click order never changes catalog order.
    exclude: bool,
    items: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    scope: Scope,
    index: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Music {
    scope: Scope,
    queue_revision: i64,
}

#[derive(Default)]
struct Program {
    tracks: Vec<String>,
    first_song: Option<String>,
    spoken: Vec<String>,
    listen_window: Vec<Value>,
    books: usize,
    reading: Vec<Value>,
    videos: usize,
    nearby: Vec<Value>,
}

impl Scope {
    pub(super) fn visit(
        self,
        db: &Connection,
        uid: i64,
        each: &mut super::OnMatch<'_>,
    ) -> Result<()> {
        if self.scan(db, uid, each)? != self.snapshot {
            return Err(Error::conflict(
                "分组或筛选结果已变化，请返回我的文件重新选择。",
            ));
        }
        Ok(())
    }

    fn scan(&self, db: &Connection, uid: i64, each: &mut super::OnMatch<'_>) -> Result<String> {
        let view = &self.view;
        view.validate()?;
        if self.owner != preference_owner(db, uid)? {
            return Err(Error::conflict("账号已切换，请重新打开我的文件。"));
        }
        if view.page.is_none()
            || view.order.is_empty()
            || view.space == "hidden"
            || self.items.len() > 200
        {
            return Err(Error::bad("请重新选择文件。"));
        }
        if matches!(view.space.as_str(), "tag" | "folder")
            && group_type(
                db,
                uid,
                view.group.ok_or_else(|| Error::bad("请先进入分组。"))?,
            )? != view.space
        {
            return Err(Error::bad("请重新选择分组。"));
        }
        let length = self.items.len();
        let mut wanted: HashSet<_> = self.items.iter().collect();
        if length != wanted.len() {
            return Err(Error::bad("选择中有重复文件。"));
        }
        prepare_view(db, uid, view)?;
        let window = page_rows(
            db,
            uid,
            view,
            0,
            Some(&mut |item, row, r| {
                if wanted.remove(&item) == self.exclude {
                    return Ok(());
                }
                each(item, row, r)
            }),
        )?;
        if !wanted.is_empty() {
            return Err(Error::conflict(
                "分组或筛选结果已变化，请返回我的文件重新选择。",
            ));
        }
        Ok(window.snapshot)
    }

    fn program(self, db: &Connection, uid: i64, index: usize) -> Result<Program> {
        let mut program = Program::default();
        self.visit(db, uid, &mut |item, row, r| {
            match item.kind.as_str() {
                "music" => {
                    if program.tracks.is_empty() {
                        program.first_song = Some(r.get(2)?);
                    }
                    program.tracks.push(item.id);
                }
                "audiobooks" => {
                    let i = program.spoken.len();
                    if i.abs_diff(index) <= 6 {
                        let title = r.get::<_, String>(2)?;
                        let album = r.get::<_, String>(4)?;
                        program
                            .listen_window
                            .push(json!({"index":i,"title":title,"album":album}));
                    }
                    program.spoken.push(item.id);
                }
                "books" | "videos" => {
                    // Each player has its own index. The row always refers to the
                    // original mixed view, including files omitted from the list.
                    let (count, window) = if item.kind == "books" {
                        (&mut program.books, &mut program.reading)
                    } else {
                        (&mut program.videos, &mut program.nearby)
                    };
                    if count.abs_diff(index) <= 6 {
                        let title = r.get::<_, String>(2)?;
                        window.push(json!({"id":item.id,"title":title,"row":row,"index":*count}));
                    }
                    *count += 1;
                }
                _ => {}
            }
            Ok(())
        })?;
        Ok(program)
    }
}

const SPOKEN_LIMIT: usize = 2000;

impl Request {
    pub(crate) fn spoken(self, db: &Connection, uid: i64) -> Result<(Vec<String>, usize)> {
        let at = self.index as usize;
        let ids = self.scope.program(db, uid, at)?.spoken;
        if at >= ids.len() || ids.len() > SPOKEN_LIMIT {
            return Err(Error::bad("请选择有效起点，连听最多支持 2000 章。"));
        }
        Ok((ids, at))
    }
}

impl Music {
    pub(crate) fn tracks(self, db: &Connection, uid: i64, revision: i64) -> Result<Vec<String>> {
        if revision != self.queue_revision {
            return Err(Error::conflict("播放队列已变更，请重新确认。"));
        }
        let tracks = self.scope.program(db, uid, 0)?.tracks;
        if tracks.is_empty() {
            return Err(Error::bad("当前没有可播放的歌曲。"));
        }
        Ok(tracks)
    }
}

pub async fn preview(
    State(store): State<Store>,
    h: HeaderMap,
    Json(req): Json<Request>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            let program = req.scope.program(&tx, uid, req.index as usize)?;
            let revision: i64 = tx
                .query_row(
                    "SELECT revision FROM music_lists WHERE owner=? AND id='queue'",
                    [uid],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(0);
            Ok(Json(json!({
                "startPageSize":starts::PAGE,
                "music":program.tracks.len(), "musicLimit":crate::music_lists::LIMIT,
                "firstSong":program.first_song, "queueRevision":revision,
                "videos":program.videos, "nearby":program.nearby,
                "books":program.books, "reading":program.reading,
                "spoken":program.spoken.len(), "listenWindow":program.listen_window, "spokenLimit":SPOKEN_LIMIT,
            })))
        })
        .await
}
