//! The member controls this sequence independently of its source folder.
//! Visibility remains live. Never return a hidden book's ID, title or position.
use super::{Checkpoint, Scope, changed, state};
use crate::{
    auth::{preference_owner, session, user},
    db::{Error, Result, Store},
    file_organizer::{Item, OnMatch, View, check_name, prepare_view},
    metadata::CATALOG,
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

#[derive(Deserialize)]
pub struct Options {
    #[serde(default)]
    copies: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    owner: String,
    change: Operation,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Operation {
    Create {
        name: String,
        scope: Box<Scope>,
        index: usize,
    },
    Save {
        name: String,
        revision: String,
    },
    Resume {
        id: String,
        revision: String,
        index: Option<usize>,
    },
    Advance {
        id: String,
        revision: String,
        index: usize,
        book: String,
    },
    Inspect {
        id: String,
        revision: String,
    },
    Append {
        id: String,
        revision: String,
        scope: Box<Scope>,
    },
    Order {
        id: String,
        revision: String,
        order: Vec<usize>,
    },
    SyncOrder {
        id: String,
        revision: String,
        order: Vec<usize>,
        added: Vec<String>,
        book: Option<String>,
        name: Option<String>,
    },
    SaveCopy {
        id: Option<String>,
        name: String,
        books: Vec<String>,
        book: String,
    },
    Rename {
        id: String,
        revision: String,
        name: String,
    },
    Remove {
        id: String,
        revision: String,
    },
}

struct Book {
    id: String,
    title: String,
    pages: i64,
    slot: i64,
}

struct List {
    name: String,
    revision: String,
    anchor: i64,
    start: usize,
    books: Vec<Book>,
}

fn stale() -> Error {
    Error::conflict("清单或可见范围已变化，请刷新后重新选择。")
}

impl List {
    fn load(
        db: &Connection,
        uid: i64,
        id: &str,
        mut each: Option<&mut OnMatch<'_>>,
    ) -> Result<Self> {
        let (name, version, anchor): (String, String, i64) = db
            .query_row(
                "SELECT name,revision,position FROM reading_lists WHERE owner=? AND id=?",
                params![uid, id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => stale(),
                other => other.into(),
            })?;
        let mut digest = Sha256::new();
        digest.update(version.as_bytes());
        // Match the column layout of the ordinary download preview. Its
        // series and group lookups are unnecessary for a directory read.
        let extra = if each.is_some() {
            "(SELECT json_group_array(group_id) FROM organizer_members m
            WHERE m.owner=?1 AND m.kind='books' AND m.item=b.id),NULL,
            (SELECT title FROM organizer_issues i WHERE i.book=b.id)"
        } else {
            "NULL,NULL,NULL"
        };
        let mut statement = db.prepare(&format!(
            "{CATALOG}
            SELECT 'books',b.id,b.title,b.format,NULL,NULL,b.pages,NULL,{extra},j.key
            FROM reading_lists l JOIN json_each(l.books) j JOIN catalog b ON b.id=j.value
            WHERE l.owner=?1 AND l.id=?2 AND EXISTS(
                SELECT 1 FROM book_access a WHERE a.book=b.id AND a.owner IN (0,?1))
            AND NOT EXISTS(SELECT 1 FROM organizer_omitted o
                WHERE o.owner=?1 AND o.kind='books' AND o.item=b.id)
            ORDER BY j.key"
        ))?;
        let mut rows = statement.query(params![uid, id])?;
        let mut books = Vec::new();
        while let Some(r) = rows.next()? {
            let book = Book {
                id: r.get(1)?,
                title: r.get(2)?,
                pages: r.get(6)?,
                slot: r.get(11)?,
            };
            digest.update((book.slot as u64).to_le_bytes());
            digest.update(book.id.as_bytes());
            if let Some(f) = &mut each {
                f(
                    Item {
                        kind: "books".into(),
                        id: book.id.clone(),
                    },
                    books.len(),
                    r,
                )?;
            }
            books.push(book);
        }
        let start = books
            .partition_point(|b| b.slot < anchor)
            .min(books.len().saturating_sub(1));
        Ok(Self {
            name,
            revision: hex::encode(digest.finalize()),
            start,
            books,
            anchor,
        })
    }

    fn offline(&self, id: &str) -> Value {
        let items: Vec<_> = self.books.iter().map(|b| (&b.id, b.pages)).collect();
        let list = if items.is_empty() {
            Value::Null
        } else {
            json!({"items":items,"start":self.start})
        };
        json!({"id":id,"name":self.name,"revision":self.revision,"total":items.len(),"start":self.start,"list":list})
    }

    fn check(self, revision: &str) -> Result<Self> {
        if self.revision != revision {
            return Err(stale());
        }
        Ok(self)
    }

    fn window(&self, index: usize) -> Result<Value> {
        let selected = self.books.get(index).ok_or_else(stale)?;
        let reading: Vec<_> = self
            .books
            .iter()
            .enumerate()
            .skip(index.saturating_sub(6))
            .take_while(|(i, _)| *i <= index + 6)
            .map(|(i, b)| json!({"title":b.title,"id":b.id,"index":i}))
            .collect();
        Ok(
            json!({"label":self.name,"books":self.books.len(),"title":selected.title,
            "start":index,"reading":reading,"revision":self.revision}),
        )
    }
}

// Edits only ever address the visible projection of a checked revision. Keep
// hidden and inaccessible entries in storage, without telling the client
// which slots they occupy. Resolve the cursor by identity before writing.
fn originals(db: &Connection, uid: i64, id: &str) -> Result<Vec<String>> {
    let raw: String = db.query_row(
        "SELECT books FROM reading_lists WHERE owner=? AND id=?",
        params![uid, id],
        |r| r.get(0),
    )?;
    Ok(crate::metadata::decode(raw)?)
}

fn persist(db: &Connection, uid: i64, id: &str, books: &[String], position: usize) -> Result<()> {
    let json = serde_json::to_string(books).map_err(Error::internal)?;
    db.execute(
        "UPDATE reading_lists SET books=?,position=?,revision=lower(hex(randomblob(16)))
         WHERE owner=? AND id=?",
        params![json, position as i64, uid, id],
    )?;
    Ok(())
}

fn order_visible(
    db: &Connection,
    uid: i64,
    id: &str,
    list: &List,
    order: &[usize],
) -> Result<Value> {
    let mut keep = vec![false; list.books.len()];
    if order.is_empty() {
        return Err(Error::bad("清单至少保留一本可见读物。"));
    }
    for &n in order {
        if n >= keep.len() || keep[n] {
            return Err(Error::bad("清单序号重复或超出范围。"));
        }
        keep[n] = true;
    }
    let removed = list.books.len() - order.len();
    if !order.iter().copied().eq(0..list.books.len()) {
        let books = originals(db, uid, id)?;
        let anchor = books.get(list.anchor as usize).ok_or_else(stale)?;
        // If the reader removed the current book, continue with the next
        // surviving visible book in the old order, then fall back to the last.
        let current = if list.books[list.start].slot == list.anchor && !keep[list.start] {
            let mut remaining = list.books.iter().enumerate().filter(|(i, _)| keep[*i]);
            let next = remaining
                .clone()
                .find(|(_, book)| book.slot > list.anchor)
                .or_else(|| remaining.next_back())
                .ok_or_else(stale)?;
            next.1.id.clone()
        } else {
            anchor.clone()
        };
        let mut visible = list.books.iter().enumerate().peekable();
        let mut reordered = order.iter();
        let mut updated = Vec::with_capacity(books.len() - removed);
        for (slot, book) in books.into_iter().enumerate() {
            if let Some((i, _)) = visible.next_if(|(_, b)| b.slot == slot as i64) {
                if keep[i] {
                    let next = *reordered.next().ok_or_else(stale)?;
                    updated.push(list.books[next].id.clone());
                }
            } else {
                updated.push(book);
            }
        }
        if visible.next().is_some() || reordered.next().is_some() {
            return Err(stale());
        }
        let position = updated
            .iter()
            .position(|book| book == &current)
            .ok_or_else(stale)?;
        persist(db, uid, id, &updated, position)?;
    }
    Ok(json!({"name":list.name,"total":order.len(),"removedCount":removed}))
}

// An offline client knows the last visible sequence and its own downloaded
// IDs only. Stage additions in the transaction, then re-project them through
// exactly the same access and hiding rules as the online directory. Any
// stale ID, invalid order or failed cursor check rolls back the entire edit.
fn sync_order(
    db: &Connection,
    uid: i64,
    id: &str,
    mut list: List,
    order: &[usize],
    added: Vec<String>,
    book: Option<String>,
) -> Result<Value> {
    if !added.is_empty() {
        let mut all = originals(db, uid, id)?;
        let before = list.books.len();
        let after = before + added.len();
        let mut seen: HashSet<_> = all.iter().collect();
        if !added.iter().all(|key| seen.insert(key))
            || order.iter().filter(|&&n| n >= before).count() != added.len()
        {
            return Err(stale());
        }
        all.extend(added);
        persist(db, uid, id, &all, list.anchor as usize)?;
        list = List::load(db, uid, id, None)?;
        if list.books.len() != after {
            return Err(stale());
        }
    }
    order_visible(db, uid, id, &list, order)?;
    let mut result = List::load(db, uid, id, None)?;
    if let Some(book) = book {
        let slot = result
            .books
            .iter()
            .find(|b| b.id == book)
            .ok_or_else(stale)?
            .slot;
        if slot != result.anchor {
            db.execute("UPDATE reading_lists SET position=?,revision=lower(hex(randomblob(16))) WHERE owner=? AND id=?",
                params![slot,uid,id])?;
            result = List::load(db, uid, id, None)?;
        }
    }
    Ok(result.offline(id))
}

fn append(db: &Connection, uid: i64, id: &str, list: &List, scope: Scope) -> Result<Value> {
    let mut books = originals(db, uid, id)?;
    let mut seen: HashSet<_> = books.iter().cloned().collect();
    let mut count = 0;
    let before = books.len();
    scope.visit(db, uid, &mut |f, _, _| {
        if f.kind == "books" {
            count += 1;
            if seen.insert(f.id.clone()) {
                books.push(f.id);
            }
        }
        Ok(())
    })?;
    if count == 0 {
        return Err(Error::bad("请选择书籍或漫画。"));
    }
    let added = books.len() - before;
    if added > 0 {
        persist(db, uid, id, &books, list.anchor as usize)?;
    }
    Ok(json!({"name":list.name,"added":added,"skipped":count-added,"total":list.books.len()+added}))
}

pub(super) fn downloads(
    db: &Connection,
    uid: i64,
    id: &str,
    revision: &str,
    each: &mut OnMatch<'_>,
) -> Result<()> {
    prepare_view(db, uid, &View::default())?;
    List::load(db, uid, id, Some(each))?.check(revision)?;
    Ok(())
}

pub async fn directory(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(options): Query<Options>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            let mut stmt =
                tx.prepare("SELECT id FROM reading_lists WHERE owner=? ORDER BY rowid DESC")?;
            let mut lists = Vec::new();
            for row in stmt.query_map([uid], |r| r.get::<_, String>(0))? {
                let id = row?;
                let list = List::load(&tx, uid, &id, None)?;
                if options.copies {
                    lists.push(list.offline(&id));
                    continue;
                }
                let mut item = json!({"id":id,"name":list.name,"revision":list.revision,
                    "total":list.books.len(),"start":list.start});
                if let Some(b) = list.books.get(list.start) {
                    item["title"] = json!(b.title);
                }
                lists.push(item);
            }
            let mut reply = json!({"owner":preference_owner(&tx,uid)?,"lists":lists});
            if options.copies {
                reply["offlineEdit"] = json!(true);
                reply["offlineManage"] = json!(true);
            }
            Ok(Json(reply))
        })
        .await
}

fn unique<'a>(db: &Connection, uid: i64, name: &'a str, except: &str) -> Result<&'a str> {
    let name = check_name(name)?;
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM reading_lists WHERE owner=? AND name=? AND id<>?)",
        params![uid, name, except],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(Error::conflict("已有同名连读清单，请换个名称。"));
    }
    Ok(name)
}

fn rename(db: &Connection, uid: i64, id: &str, name: &str) -> Result<()> {
    let name = unique(db, uid, name, id)?;
    db.execute("UPDATE reading_lists SET name=?,revision=lower(hex(randomblob(16))) WHERE owner=? AND id=?",
        params![name,uid,id])?;
    Ok(())
}

fn insert(
    db: &Connection,
    uid: i64,
    proposed: Option<String>,
    name: &str,
    books: Vec<String>,
    index: usize,
) -> Result<Value> {
    let name = unique(db, uid, name, "")?;
    if index >= books.len() {
        return Err(changed());
    }
    let ids = serde_json::to_string(&books).map_err(Error::internal)?;
    // An offline client allocates a random identity before its first send.
    // A replay can never overwrite a newer version, even after a rename.
    if proposed.as_ref().is_some_and(|id| {
        id.len() != 32
            || !id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }) {
        return Err(Error::bad("清单编号无效。"));
    }
    let id: String = db
        .query_row(
            "INSERT INTO reading_lists(id,owner,name,books,position)
         VALUES(coalesce(?, lower(hex(randomblob(16)))),?,?,?,?)
         ON CONFLICT(id) DO NOTHING RETURNING id",
            params![proposed, uid, name, ids, index as i64],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(stale)?;
    Ok(json!({"id":id,"name":name,"total":books.len()}))
}

pub async fn handle(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(req): Json<Request>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db| apply(db, &key, req)).await
}

fn apply(db: &mut Connection, key: &str, req: Request) -> Result<Json<Value>> {
    let behavior = if matches!(
        req.change,
        Operation::Resume { .. } | Operation::Inspect { .. }
    ) {
        TransactionBehavior::Deferred
    } else {
        TransactionBehavior::Immediate
    };
    let tx = db.transaction_with_behavior(behavior)?;
    let uid = user(&tx, key)?.id;
    if req.owner != preference_owner(&tx, uid)? {
        return Err(stale());
    }
    let load = |id: &str, revision: &str| List::load(&tx, uid, id, None)?.check(revision);
    let result = match req.change {
        Operation::Save { name, revision } => {
            if state(&tx, uid)?["revision"] != revision {
                return Err(changed());
            }
            let mut mark = Checkpoint::load(&tx, uid)?;
            let mut books = Vec::new();
            mark.resolve(
                &tx,
                uid,
                true,
                Some(&mut |f, _, _| {
                    books.push(f.id);
                    Ok(())
                }),
            )?;
            insert(&tx, uid, None, &name, books, mark.index)?
        }
        Operation::Create { name, scope, index } => {
            let mut books = Vec::new();
            scope.visit(&tx, uid, &mut |f, _, _| {
                if f.kind == "books" {
                    books.push(f.id);
                }
                Ok(())
            })?;
            insert(&tx, uid, None, &name, books, index)?
        }
        Operation::Resume {
            id,
            revision,
            index,
        } => {
            let list = load(&id, &revision)?;
            list.window(index.unwrap_or(list.start))?
        }
        Operation::Advance {
            id,
            revision,
            index,
            book,
        } => {
            let list = load(&id, &revision)?;
            let selected = list
                .books
                .get(index)
                .filter(|b| b.id == book)
                .ok_or_else(stale)?;
            if list.anchor == selected.slot {
                json!({"revision":revision})
            } else {
                tx.execute("UPDATE reading_lists SET position=?,revision=lower(hex(randomblob(16))) WHERE owner=? AND id=?",
                        params![selected.slot,uid,id])?;
                json!({"revision":List::load(&tx,uid,&id,None)?.revision})
            }
        }
        Operation::SyncOrder {
            id,
            revision,
            order,
            added,
            book,
            name,
        } => {
            let list = load(&id, &revision)?;
            if let Some(name) = &name {
                rename(&tx, uid, &id, name)?;
            }
            // Renaming an entirely hidden list must not clear its contents.
            if name.is_some()
                && list.books.is_empty()
                && order.is_empty()
                && added.is_empty()
                && book.is_none()
            {
                List::load(&tx, uid, &id, None)?.offline(&id)
            } else {
                sync_order(&tx, uid, &id, list, &order, added, book)?
            }
        }
        Operation::SaveCopy {
            id,
            name,
            books,
            book,
        } => {
            let size = books.len();
            let index = books.iter().position(|id| *id == book).ok_or_else(stale)?;
            if books.iter().collect::<HashSet<_>>().len() != size {
                return Err(stale());
            }
            let created = insert(&tx, uid, id, &name, books, index)?;
            let id = created["id"].as_str().ok_or_else(stale)?;
            let copy = List::load(&tx, uid, id, None)?;
            if copy.books.len() != size {
                return Err(stale());
            }
            copy.offline(id)
        }
        Operation::Inspect { id, revision } => {
            let list = load(&id, &revision)?;
            let titles: Vec<_> = list.books.iter().map(|b| &b.title).collect();
            json!({"name":list.name,"titles":titles,"start":list.start})
        }
        Operation::Order {
            id,
            revision,
            order,
        } => order_visible(&tx, uid, &id, &load(&id, &revision)?, &order)?,
        Operation::Append {
            id,
            revision,
            scope,
        } => append(&tx, uid, &id, &load(&id, &revision)?, *scope)?,
        Operation::Rename { id, revision, name } => {
            load(&id, &revision)?;
            rename(&tx, uid, &id, &name)?;
            json!({"id":id,"name":name.trim()})
        }
        Operation::Remove { id, revision } => {
            load(&id, &revision)?;
            tx.execute(
                "DELETE FROM reading_lists WHERE owner=? AND id=?",
                params![uid, id],
            )?;
            json!({"removed":true})
        }
    };
    tx.commit()?;
    Ok(Json(result))
}
