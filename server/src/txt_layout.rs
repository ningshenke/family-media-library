use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
    format::decode_txt,
    library::{available, read_book},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path as FsPath;

#[derive(Serialize)]
struct Chapter {
    page: u32,
    offset: u32,
    title: String,
    generated: bool,
}

#[derive(Default)]
struct Edit {
    revision: i64,
    prefix: String,
    parent: Option<i64>,
    undo: bool,
}
fn edit(db: &Connection, uid: i64, id: &str, revision: Option<i64>) -> Result<Edit> {
    Ok(db
        .query_row(
            "SELECT revision,prefix,parent,undo FROM txt_rule_edits WHERE user_id=?1 AND book=?2
         AND (?3 IS NULL OR revision=?3) ORDER BY revision DESC LIMIT 1",
            params![uid, id, revision],
            |r| {
                Ok(Edit {
                    revision: r.get(0)?,
                    prefix: r.get(1)?,
                    parent: r.get(2)?,
                    undo: r.get(3)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default())
}
fn headings(db: &Connection, id: &str, prefix: &str) -> Result<Vec<Chapter>> {
    let mut q = db.prepare(if prefix.is_empty() {
        "SELECT number,0,heading,0 FROM pages WHERE book=?1 AND heading IS NOT NULL AND ?2='' ORDER BY number"
    } else {
        "SELECT page,offset,title,generated FROM txt_headings WHERE book=?1 AND prefix=?2 ORDER BY page,offset"
    })?;
    Ok(q.query_map(params![id, prefix], |r| {
        Ok(Chapter {
            page: r.get(0)?,
            offset: r.get(1)?,
            title: r.get(2)?,
            generated: r.get(3)?,
        })
    })?
    .collect::<rusqlite::Result<_>>()?)
}
fn snapshot(db: &Connection, id: &str, e: &Edit) -> Result<Value> {
    let toc = if e.prefix.is_empty() {
        None
    } else {
        Some(headings(db, id, &e.prefix)?)
    };
    Ok(json!({"revision":e.revision,"prefix":e.prefix,"canUndo":e.parent.is_some(),"chapters":toc}))
}
fn is_txt(db: &Connection, id: &str) -> Result<bool> {
    Ok(
        db.query_row("SELECT format='txt' FROM books WHERE id=?", [id], |r| {
            r.get(0)
        })?,
    )
}
pub fn for_book(db: &Connection, uid: i64, id: &str) -> Result<Option<Value>> {
    if !is_txt(db, id)? {
        return Ok(None);
    }
    Ok(Some(snapshot(db, id, &edit(db, uid, id, None)?)?))
}
pub fn search_prefix(db: &Connection, uid: i64, id: &str, revision: i64) -> Result<String> {
    let e = edit(db, uid, id, None)?;
    if e.revision != revision {
        return Err(changed());
    }
    Ok(e.prefix)
}
fn changed() -> Error {
    Error::conflict("个人目录已在另一端修改，请重新打开阅读页后再试")
}
fn check(db: &Connection, key: &str, id: &str) -> Result<i64> {
    let uid = user(db, key)?.id;
    available(db, uid, id)?;
    if !is_txt(db, id)? {
        return Err(Error::bad("目录规则只适用于 TXT"));
    }
    Ok(uid)
}
#[derive(Deserialize)]
pub struct Rule {
    prefix: String,
    revision: i64,
}
impl Rule {
    fn validate(&mut self) -> Result<()> {
        if self.prefix.chars().count() > 60 || self.prefix.chars().any(char::is_control) {
            return Err(Error::bad("标题前缀最多 60 个字符，且只能输入一行"));
        }
        if self.prefix.trim().is_empty() {
            self.prefix.clear();
        }
        Ok(())
    }
}

// Only actual source line starts may become headings. A page boundary can also fall
// in the middle of a long line. Walk the verified source and indexed pages together.
fn locate(db: &Connection, id: &str, source: &str, prefix: &str) -> Result<Vec<Chapter>> {
    let mismatch = || Error::conflict("原件行与已入库正文不一致，无法确认目录位置");
    let mut lines = source
        .split(['\r', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut rest = "";
    let mut result = Vec::new();
    let mut q = db.prepare("SELECT number,body FROM pages WHERE book=? ORDER BY number")?;
    let mut rows = q.query([id])?;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let page: u32 = row.get(0)?;
        let body: String = row.get(1)?;
        let mut offset = 0;
        for piece in body.split('\n') {
            if rest.is_empty() {
                rest = lines.next().ok_or_else(mismatch)?;
                if rest.starts_with(prefix) && rest.chars().take(81).count() <= 80 {
                    if result.len() >= 120_000 {
                        return Err(Error::bad("标题过多，请缩小前缀范围"));
                    }
                    result.push(Chapter {
                        page,
                        offset,
                        title: rest.to_owned(),
                        generated: false,
                    });
                }
            } else if offset != 0 {
                return Err(mismatch());
            }
            rest = rest.strip_prefix(piece).ok_or_else(mismatch)?;
            offset += piece.chars().count() as u32 + 1;
        }
        count = page + 1;
    }
    if !rest.is_empty() || lines.next().is_some() || count == 0 {
        return Err(mismatch());
    }
    if result.is_empty() {
        for (index, page) in (0..count).step_by(80).enumerate() {
            let title = if count <= 80 {
                "正文".into()
            } else {
                format!("正文 {}", index + 1)
            };
            result.push(Chapter {
                page,
                offset: 0,
                title,
                generated: true,
            });
        }
    } else if result[0].page != 0 || result[0].offset != 0 {
        result.insert(
            0,
            Chapter {
                page: 0,
                offset: 0,
                title: "前言".into(),
                generated: true,
            },
        );
    }
    Ok(result)
}
fn from_source(db: &Connection, root: &FsPath, id: &str, prefix: &str) -> Result<Vec<Chapter>> {
    let mut q = db.prepare("SELECT path FROM locations WHERE book=? ORDER BY path")?;
    for path in q.query_map([id], |r| r.get::<_, String>(0))? {
        if let Ok(bytes) = read_book(root, &root.join(path?))
            && digest(&bytes) == id
        {
            return locate(db, id, &decode_txt(&bytes)?, prefix);
        }
    }
    Err(Error::conflict(
        "原 TXT 已移走或内容已变化，请放回原件或重新扫描",
    ))
}
fn cached(db: &Connection, id: &str, prefix: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM txt_headings WHERE book=? AND prefix=?)",
        params![id, prefix],
        |row| row.get(0),
    )?)
}

fn busy(_: tokio::sync::TryAcquireError) -> Error {
    Error(
        StatusCode::TOO_MANY_REQUESTS,
        "正在生成目录，请稍后重试".into(),
    )
}

pub async fn preview(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(mut rule): Json<Rule>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    rule.validate()?;
    let root = store.books.clone();
    let gate = store.txt_layout_work.clone();
    store
        .work(move |db| {
            let uid = check(db, &key, &id)?;
            if edit(db, uid, &id, None)?.revision != rule.revision {
                return Err(changed());
            }
            let _permit = gate.try_acquire_owned().map_err(busy)?;
            let mut chapters = headings(db, &id, &rule.prefix)?;
            if !rule.prefix.is_empty() && chapters.is_empty() {
                chapters = from_source(db, &root, &id, &rule.prefix)?;
            }
            let matched = chapters.iter().filter(|c| !c.generated).count();
            Ok(Json(json!({
                "count": chapters.len(),
                "matched": matched,
                "chapters": &chapters[..chapters.len().min(24)],
                "revision": rule.revision
            })))
        })
        .await
}

// Returning the effective state makes retries safe, including a response lost after commit.
fn already_applied(
    db: &Connection,
    id: &str,
    rule: &Rule,
    current: &Edit,
) -> Result<Option<Json<Value>>> {
    if rule.revision < 0 || rule.revision > current.revision {
        return Err(changed());
    }
    if current.prefix == rule.prefix {
        return Ok(Some(Json(snapshot(db, id, current)?)));
    }
    if rule.revision != current.revision {
        return Err(changed());
    }
    Ok(None)
}

pub async fn apply(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(mut rule): Json<Rule>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    rule.validate()?;
    let root = store.books.clone();
    let gate = store.txt_layout_work.clone();
    store.work(move |db| {
        let uid = check(db, &key, &id)?;
        if let Some(saved) = already_applied(db, &id, &rule, &edit(db, uid, &id, None)?)? {
            return Ok(saved);
        }
        let _permit = gate.try_acquire_owned().map_err(busy)?;
        let chapters = if rule.prefix.is_empty() || cached(db, &id, &rule.prefix)? {
            Vec::new()
        } else {
            from_source(db, &root, &id, &rule.prefix)?
        };
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        check(&tx, &key, &id)?;
        let current = edit(&tx, uid, &id, None)?;
        if let Some(saved) = already_applied(&tx, &id, &rule, &current)? {
            return Ok(saved);
        }
        if !chapters.is_empty() {
            let mut insert = tx.prepare(
                "INSERT OR IGNORE INTO txt_headings(book,prefix,page,offset,title,generated) VALUES(?,?,?,?,?,?)"
            )?;
            for c in chapters {
                insert.execute(params![id, rule.prefix, c.page, c.offset, c.title, c.generated])?;
            }
        }
        tx.execute(
            "INSERT INTO txt_rule_edits(user_id,book,revision,prefix,parent,undo) VALUES(?,?,?,?,?,0)",
            params![uid, id, current.revision + 1, rule.prefix, current.revision]
        )?;
        let state = snapshot(&tx, &id, &edit(&tx, uid, &id, None)?)?;
        tx.commit()?;
        Ok(Json(state))
    }).await
}

#[derive(Deserialize)]
pub struct Undo {
    revision: i64,
}
pub async fn undo(
    State(store): State<Store>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(req): Json<Undo>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid = check(&tx, &key, &id)?;
        let current = edit(&tx, uid, &id, None)?;
        if current.undo && req.revision == current.revision - 1 {
            return Ok(Json(snapshot(&tx, &id, &current)?));
        }
        if req.revision != current.revision {
            return Err(changed());
        }
        let Some(parent) = current.parent else {
            return Err(Error::bad("没有可撤销的目录修改"));
        };
        let previous = edit(&tx, uid, &id, Some(parent))?;
        tx.execute(
            "INSERT INTO txt_rule_edits(user_id,book,revision,prefix,parent,undo) VALUES(?,?,?,?,?,1)",
            params![uid, id, current.revision + 1, previous.prefix, previous.parent]
        )?;
        let state = snapshot(&tx, &id, &edit(&tx, uid, &id, None)?)?;
        tx.commit()?;
        Ok(Json(state))
    }).await
}
