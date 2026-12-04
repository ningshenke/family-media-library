use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    library::available,
    locator::Locator,
};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Correction {
    pub page: u32,
    pub offset: u32,
    pub end_offset: u32,
    pub quote: String,
    pub replacement: String,
}

fn from_row(row: &rusqlite::Row) -> rusqlite::Result<Correction> {
    Ok(Correction {
        page: row.get(0)?,
        offset: row.get(1)?,
        end_offset: row.get(2)?,
        quote: row.get(3)?,
        replacement: row.get(4)?,
    })
}
#[derive(Default)]
struct History {
    revision: i64,
    parent: Option<i64>,
    undo: bool,
}
impl History {
    fn head(&self) -> Option<i64> {
        if self.undo {
            self.parent
        } else if self.revision > 0 {
            Some(self.revision)
        } else {
            None
        }
    }
}
fn history(db: &Connection, uid: i64, book: &str) -> Result<History> {
    Ok(db
        .query_row(
            "SELECT revision,parent,undo FROM correction_history
        WHERE user_id=? AND book=? ORDER BY revision DESC LIMIT 1",
            params![uid, book],
            |r| {
                Ok(History {
                    revision: r.get(0)?,
                    parent: r.get(1)?,
                    undo: r.get(2)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default())
}
pub fn revision(db: &Connection, uid: i64, book: &str) -> Result<i64> {
    Ok(history(db, uid, book)?.revision)
}
fn items(db: &Connection, uid: i64, book: &str) -> Result<Vec<Correction>> {
    let mut stmt = db.prepare(
        "SELECT page,offset,end_offset,quote,replacement FROM text_corrections
        WHERE user_id=? AND book=? ORDER BY page,offset",
    )?;
    Ok(stmt
        .query_map(params![uid, book], from_row)?
        .collect::<rusqlite::Result<_>>()?)
}
pub fn project_page(
    db: &Connection,
    uid: i64,
    book: &str,
    page: u32,
    expected: i64,
) -> Result<Projection> {
    if revision(db, uid, book)? != expected {
        return Err(stale());
    }
    let raw = Locator { page, offset: 0 }.checked_body(db, book)?;
    let mut stmt = db.prepare(
        "SELECT page,offset,end_offset,quote,replacement FROM text_corrections
        WHERE user_id=? AND book=? AND page=? ORDER BY offset",
    )?;
    let rules = stmt
        .query_map(params![uid, book, page], from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Projection::new(raw, &rules))
}
pub fn search_rules(
    db: &Connection,
    uid: i64,
    book: &str,
    expected: i64,
) -> Result<BTreeMap<u32, Vec<Correction>>> {
    if revision(db, uid, book)? != expected {
        return Err(stale());
    }
    let mut grouped = BTreeMap::new();
    if expected != 0 {
        for edit in items(db, uid, book)? {
            grouped.entry(edit.page).or_insert_with(Vec::new).push(edit);
        }
    }
    Ok(grouped)
}
fn stale() -> Error {
    Error::conflict("个人正文已在另一设备修改，请重新载入后再试")
}
fn actor(db: &Connection, key: &str, id: &str) -> Result<i64> {
    let uid = user(db, key)?.id;
    available(db, uid, id)?;
    Ok(uid)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    revision: i64,
    can_undo: bool,
    items: Vec<Correction>,
}
fn snapshot(db: &Connection, uid: i64, id: &str) -> Result<Json<Snapshot>> {
    let h = history(db, uid, id)?;
    Ok(Json(Snapshot {
        revision: h.revision,
        can_undo: h.head().is_some(),
        items: items(db, uid, id)?,
    }))
}
pub async fn list(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Snapshot>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = actor(&tx, &key, &id)?;
            snapshot(&tx, uid, &id)
        })
        .await
}
fn put(db: &Connection, uid: i64, id: &str, at: Locator, value: Option<&Correction>) -> Result<()> {
    if let Some(c) = value {
        db.execute(
            "INSERT INTO text_corrections(user_id,book,page,offset,end_offset,quote,replacement)
            VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id,book,page,offset) DO UPDATE SET
            end_offset=excluded.end_offset,quote=excluded.quote,replacement=excluded.replacement",
            params![
                uid,
                id,
                at.page,
                at.offset,
                c.end_offset,
                c.quote,
                c.replacement
            ],
        )?;
    } else {
        db.execute(
            "DELETE FROM text_corrections WHERE user_id=? AND book=? AND page=? AND offset=?",
            params![uid, id, at.page, at.offset],
        )?;
    }
    Ok(())
}
fn encode(item: Option<&Correction>) -> Result<Option<String>> {
    item.map(serde_json::to_string)
        .transpose()
        .map_err(Error::internal)
}
impl Correction {
    fn validate(&self, db: &Connection, book: &str) -> Result<()> {
        let size = self.end_offset.checked_sub(self.offset).unwrap_or_default();
        if size == 0
            || size > 4000
            || size as usize != self.quote.chars().count()
            || self.replacement.chars().count() > 4000
            || self.replacement.contains('\0')
        {
            return Err(Error::bad("选区和替换文字最多 4000 字，请核对选区"));
        }
        if self.replacement == self.quote {
            return Err(Error::bad("替换内容与原文相同"));
        }
        let at = Locator {
            page: self.page,
            offset: self.offset,
        };
        let text = at.checked_body(db, book)?;
        if !text
            .chars()
            .skip(self.offset as usize)
            .take(size as usize)
            .eq(self.quote.chars())
        {
            return Err(Error::conflict("选区原文已变化，请重新选择"));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum Operation {
    Save { item: Correction },
    Remove { page: u32, offset: u32 },
}
#[derive(Deserialize)]
pub struct Change {
    revision: i64,
    #[serde(flatten)]
    operation: Operation,
}
pub async fn change(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<Change>,
) -> Result<Json<Snapshot>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid = actor(&tx,&key,&id)?;
        let h = history(&tx,uid,&id)?;
        if req.revision<0 || req.revision>h.revision {return Err(stale());}
        let (at,desired)=match &req.operation {
            Operation::Save {item} => (Locator{page:item.page,offset:item.offset},Some(item)),
            Operation::Remove {page,offset} => (Locator{page:*page,offset:*offset},None),
        };
        let previous=tx.query_row("SELECT page,offset,end_offset,quote,replacement FROM text_corrections
            WHERE user_id=? AND book=? AND page=? AND offset=?",params![uid,id,at.page,at.offset],from_row).optional()?;
        if previous.as_ref()==desired {return snapshot(&tx,uid,&id);}
        if req.revision!=h.revision {return Err(stale());}
        if let Some(item)=desired {
            item.validate(&tx,&id)?;
            let overlap:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM text_corrections WHERE user_id=?1
                AND book=?2 AND page=?3 AND offset<>?4 AND offset<?5 AND end_offset>?4)",
                params![uid,id,at.page,at.offset,item.end_offset],|r|r.get(0))?;
            if overlap {return Err(Error::conflict("选区与已有整理重叠，请先编辑或移除该项"));}
            if previous.is_none() {
                let count:u32=tx.query_row("SELECT count(*) FROM text_corrections WHERE user_id=? AND book=?",params![uid,id],|r|r.get(0))?;
                if count>=500 {return Err(Error::bad("每本书最多保留 500 项个人正文整理"));}
            }
        }
        put(&tx,uid,&id,at,desired)?;
        tx.execute("INSERT INTO correction_history(user_id,book,revision,parent,undo,page,offset,before_edit,after_edit)
            VALUES(?,?,?,?,0,?,?,?,?)",params![uid,id,h.revision+1,h.head(),at.page,at.offset,encode(previous.as_ref())?,encode(desired)?])?;
        let result=snapshot(&tx,uid,&id)?;
        tx.commit()?;
        Ok(result)
    }).await
}
#[derive(Deserialize)]
pub struct Undo {
    revision: i64,
}
pub async fn undo(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<Undo>,
) -> Result<Json<Snapshot>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=actor(&tx,&key,&id)?;
        let h=history(&tx,uid,&id)?;
        if h.undo && req.revision==h.revision-1 {return snapshot(&tx,uid,&id);}
        if req.revision!=h.revision {return Err(stale());}
        let head=h.head().ok_or_else(||Error::bad("没有可撤销的正文修改"))?;
        let (parent,at,before,after):(Option<i64>,Locator,Option<String>,Option<String>)=tx.query_row(
            "SELECT parent,page,offset,before_edit,after_edit FROM correction_history
             WHERE user_id=? AND book=? AND revision=?",params![uid,id,head],
             |r|Ok((r.get(0)?,Locator{page:r.get(1)?,offset:r.get(2)?},r.get(3)?,r.get(4)?)))?;
        let restored=before.as_deref().map(serde_json::from_str::<Correction>).transpose().map_err(Error::internal)?;
        put(&tx,uid,&id,at,restored.as_ref())?;
        tx.execute("INSERT INTO correction_history(user_id,book,revision,parent,undo,page,offset,before_edit,after_edit)
            VALUES(?,?,?,?,1,?,?,?,?)",params![uid,id,h.revision+1,parent,at.page,at.offset,after,before])?;
        let result=snapshot(&tx,uid,&id)?;
        tx.commit()?;
        Ok(result)
    }).await
}

struct Span {
    source: u32,
    source_end: u32,
    view: u32,
    view_end: u32,
}
pub struct Projection {
    pub text: String,
    spans: Vec<Span>,
}
impl Projection {
    pub fn new(text: String, rules: &[Correction]) -> Self {
        if rules.is_empty() {
            return Self {
                text,
                spans: Vec::new(),
            };
        }
        let mut chars = text.chars();
        let mut shown = String::with_capacity(text.len());
        let mut spans = Vec::new();
        let (mut source, mut view) = (0, 0);
        for c in rules {
            if c.offset < source {
                continue;
            }
            while source < c.offset {
                let Some(ch) = chars.next() else {
                    break;
                };
                shown.push(ch);
                source += 1;
                view += 1;
            }
            if source != c.offset || !chars.as_str().starts_with(&c.quote) {
                continue;
            }
            chars = chars.as_str()[c.quote.len()..].chars();
            shown.push_str(&c.replacement);
            let end = view + c.replacement.chars().count() as u32;
            spans.push(Span {
                source,
                source_end: c.end_offset,
                view,
                view_end: end,
            });
            source = c.end_offset;
            view = end;
        }
        shown.push_str(chars.as_str());
        Self { text: shown, spans }
    }
    pub fn view(&self, at: u32) -> u32 {
        let (mut source, mut view) = (0, 0);
        for s in &self.spans {
            if at < s.source {
                break;
            }
            if at < s.source_end {
                return s.view;
            }
            source = s.source_end;
            view = s.view_end;
        }
        view + (at - source)
    }
    pub fn source(&self, at: u32, end: bool) -> u32 {
        let (mut source, mut view) = (0, 0);
        for s in &self.spans {
            if at < s.view || (end && at == s.view) {
                break;
            }
            if at < s.view_end {
                return if end { s.source_end } else { s.source };
            }
            source = s.source_end;
            view = s.view_end;
        }
        source + (at - view)
    }
}
