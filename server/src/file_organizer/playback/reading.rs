//! A personal continuation point for an online reading list. Revalidate the
//! ordered books, rather than trusting a row number or cached display names.
pub(crate) mod named;
use super::{super::OnMatch, Scope};
use crate::{
    auth::{preference_owner, session, user},
    db::{Error, Result, Store},
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    owner: String,
    revision: String,
    change: Operation,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Operation {
    Remember {
        scope: Box<Scope>,
        book: String,
        index: usize,
    },
    Advance {
        book: String,
        index: usize,
    },
    Resume,
    Forget,
}

#[derive(Serialize, Deserialize)]
struct Checkpoint {
    scope: Scope,
    book: String,
    index: usize,
    order: String,
}

pub(crate) fn state(db: &Connection, uid: i64) -> Result<Value> {
    Ok(db
        .query_row(
            "SELECT revision,checkpoint IS NOT NULL FROM reading_runs WHERE owner=?",
            [uid],
            |r| Ok(json!({"revision":r.get::<_,String>(0)?, "saved":r.get::<_,bool>(1)?})),
        )
        .optional()?
        .unwrap_or_else(|| json!({"revision":"", "saved":false})))
}

fn changed() -> Error {
    Error::conflict("连读内容或顺序已变化，请重新选择读物。")
}

impl Checkpoint {
    fn load(db: &Connection, uid: i64) -> Result<Self> {
        let raw: Option<String> = db
            .query_row(
                "SELECT checkpoint FROM reading_runs WHERE owner=?",
                [uid],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        Ok(crate::metadata::decode(raw.ok_or_else(changed)?)?)
    }
    fn resolve(
        &mut self,
        db: &Connection,
        uid: i64,
        restoring: bool,
        mut copies: Option<&mut OnMatch<'_>>,
    ) -> Result<Value> {
        let mut count = 0;
        let mut selected = None;
        let mut digest = Sha256::new();
        let snapshot = self.scope.scan(db, uid, &mut |item, row, r| {
            if item.kind == "books" {
                digest.update((item.id.len() as u64).to_le_bytes());
                digest.update(item.id.as_bytes());
                if count == self.index && item.id == self.book {
                    selected = Some((r.get::<_, String>(2)?, row));
                }
                if let Some(visit) = &mut copies {
                    visit(item, count, r)?;
                }
                count += 1;
            }
            Ok(())
        })?;
        let (title, row) = selected.ok_or_else(changed)?;
        let order = hex::encode(digest.finalize());
        // A scan may have added an unrelated film or an unselected file.
        // Only issue a fresh scope once every included book still matches.
        if restoring {
            if self.order != order {
                return Err(changed());
            }
            self.scope.snapshot = snapshot;
        } else {
            if self.scope.snapshot != snapshot {
                return Err(changed());
            }
            self.order = order;
        }
        let label = if let Some(id) = self.scope.view.group {
            db.query_row(
                "SELECT name FROM organizer_groups WHERE owner=? AND id=? AND hidden=0",
                params![uid, id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .ok_or_else(changed)?
        } else {
            "所选文件".to_string()
        };
        Ok(json!({"title":title,"label":label,"total":count,"row":row,
            "start":self.index,"scope":self.scope}))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::file_organizer) struct Download {
    id: Option<String>,
    owner: String,
    revision: String,
}

impl Download {
    // Rebuild the exact set of books at preview and again at confirmation.
    // Only a complete successful scan can release its buffered results.
    pub(in crate::file_organizer) fn visit(
        self,
        db: &Connection,
        uid: i64,
        each: &mut OnMatch<'_>,
    ) -> Result<Option<i64>> {
        if self.owner != preference_owner(db, uid)? {
            return Err(changed());
        }
        if let Some(id) = self.id {
            named::downloads(db, uid, &id, &self.revision, each)?;
            return Ok(None);
        }
        if state(db, uid)?["revision"] != self.revision {
            return Err(changed());
        }
        let mut mark = Checkpoint::load(db, uid)?;
        mark.resolve(db, uid, true, Some(each))?;
        Ok(mark.scope.view.group)
    }
}

// An offline copy needs identities and lengths to distinguish an excerpt
// from a whole book. Never cache the originating query, titles or paths.
pub async fn offline(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            let info = state(&tx, uid)?;
            let mut list = Value::Null;
            if info["saved"] == true {
                let mut mark = Checkpoint::load(&tx, uid)?;
                let mut items = Vec::new();
                match mark.resolve(
                    &tx,
                    uid,
                    true,
                    Some(&mut |item, _, r| {
                        items.push((item.id, r.get::<_, i64>(6)?));
                        Ok(())
                    }),
                ) {
                    Ok(_) => list = json!({"items":items,"start":mark.index}),
                    Err(e) if e.0.is_client_error() => {}
                    Err(e) => return Err(e),
                }
            }
            Ok(Json(
                json!({"owner":preference_owner(&tx,uid)?,"revision":info["revision"],"list":list}),
            ))
        })
        .await
}

pub async fn handle(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let behavior = if matches!(request.change, Operation::Resume) {
            TransactionBehavior::Deferred
        } else { TransactionBehavior::Immediate };
        let tx = db.transaction_with_behavior(behavior)?;
        let uid = user(&tx, &key)?.id;
        if request.owner != preference_owner(&tx, uid)? || state(&tx, uid)?["revision"] != request.revision {
            return Err(Error::conflict("账号或上次连读已变化，请刷新我的文件。"));
        }
        let data = match request.change {
            Operation::Resume => {
                let mut mark=Checkpoint::load(&tx,uid)?;
                return match mark.resolve(&tx, uid, true, None) {
                    Ok(result) => Ok(Json(result)),
                    // Never return stale file or group details, including IDs
                    // and search terms, if this list can no longer be used.
                    Err(e) if e.0.is_client_error() => Ok(Json(Value::Null)),
                    Err(e) => Err(e),
                };
            }
            Operation::Advance {book,index} => {
                let mut mark=Checkpoint::load(&tx,uid)?;
                mark.book=book;
                mark.index=index;
                mark.resolve(&tx,uid,true,None)?;
                Some(serde_json::to_string(&mark).map_err(Error::internal)?)
            }
            Operation::Forget => None,
            Operation::Remember {scope,book,index} => {
                let mut mark = Checkpoint {scope:*scope, book,index,order:String::new()};
                mark.resolve(&tx, uid, false,None)?;
                Some(serde_json::to_string(&mark).map_err(Error::internal)?)
            }
        };
        tx.execute("INSERT INTO reading_runs(owner,revision,checkpoint) VALUES(?,lower(hex(randomblob(16))),?)
            ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision, checkpoint=excluded.checkpoint",params![uid,data])?;
        let result = state(&tx,uid)?;
        tx.commit()?;
        Ok(Json(result))
    }).await
}
