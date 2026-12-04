use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    edition_positions::{self, Match, Span},
    originals,
    upload_directory::Directory,
};
use axum::{Json, extract::State, http::HeaderMap};
use ring::hmac;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
    sync::OnceLock,
};

#[derive(Deserialize, Serialize)]
pub struct BookFile {
    id: String,
    path: String,
}
#[derive(Deserialize, Serialize)]
pub struct Selection {
    old: BookFile,
    new: BookFile,
}
#[derive(Deserialize)]
pub struct Confirm {
    #[serde(flatten)]
    selection: Selection,
    token: String,
}

// The payload participates in the preview signature. Notes and reader identities stay on the server.
const RECORDS:&str="
SELECT 'shelf',user_id,0,NULL,0,0,'',json_array(added_at) FROM shelf WHERE book=?1
UNION ALL SELECT 'mark',user_id,0,NULL,0,0,'',json_array(mark,revision) FROM shelf_marks WHERE book=?1
UNION ALL SELECT 'opened',user_id,0,NULL,0,0,'',json_array(opened_at) FROM book_last_opened WHERE book=?1
UNION ALL SELECT 'review',user_id,0,NULL,0,0,'',json_array(body,revision,updated_at) FROM book_reviews WHERE book=?1
UNION ALL SELECT 'pdf',user_id,0,NULL,0,0,'',json_array(mode) FROM pdf_preferences WHERE book=?1
UNION ALL SELECT 'progress',user_id,0,page,offset,offset,'',json_array(revision,updated_at) FROM progress WHERE book=?1
UNION ALL SELECT 'history',user_id,revision,page,offset,offset,'',json_array(saved_at) FROM progress_history WHERE book=?1
UNION ALL SELECT 'bookmark',user_id,id,page,offset,offset,'',json_array(quote,created_at) FROM bookmarks WHERE book=?1
UNION ALL SELECT 'annotation',user_id,id,page,offset,end_offset,quote,json_array(color,note,tags,revision,created_at,updated_at) FROM annotations WHERE book=?1
ORDER BY 1,2,3";

#[derive(Clone, Hash, PartialEq, Eq, Serialize)]
struct Key {
    kind: String,
    uid: i64,
    id: i64,
}
struct Row {
    key: Key,
    at: Option<Span>,
    quote: String,
    stamp: [u8; 32],
}
fn records(db: &Connection, book: &str) -> Result<Vec<Row>> {
    let mut query = db.prepare_cached(RECORDS)?;
    let rows = query.query_map([book], |r| {
        let page: Option<i64> = r.get(3)?;
        let offset = r.get(4)?;
        let end = r.get(5)?;
        Ok(Row {
            key: Key {
                kind: r.get(0)?,
                uid: r.get(1)?,
                id: r.get(2)?,
            },
            at: page.map(|page| Span { page, offset, end }),
            quote: r.get(6)?,
            stamp: Sha256::digest(r.get_ref(7)?.as_str()?.as_bytes()).into(),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
fn digest(rows: &[Row]) -> Vec<u8> {
    let mut hash = Sha256::new();
    for r in rows {
        hash.update(r.key.kind.as_bytes());
        hash.update(r.key.uid.to_le_bytes());
        hash.update(r.key.id.to_le_bytes());
        if let Some(s) = r.at {
            for value in [s.page, s.offset, s.end] {
                hash.update(value.to_le_bytes());
            }
        }
        hash.update(Sha256::digest(r.quote.as_bytes()));
        hash.update(r.stamp);
    }
    hash.finalize().to_vec()
}
fn check_ref(db: &Connection, file: &BookFile) -> Result<()> {
    if file.id.len() != 64
        || !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM shared_locations WHERE book=? AND path=?)",
            params![file.id, file.path],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Err(Error::conflict("书籍原件或索引已变化，请重新选择两个版本"));
    }
    Ok(())
}
fn check_original(root: &Path, file: &BookFile) -> Result<()> {
    let (folder, name) = file.path.rsplit_once('/').unwrap_or(("", &file.path));
    crate::library::portable_name(name)?;
    let dir = Directory::open(root, folder)?;
    let path = dir.child(name);
    if !std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file())
        || crate::comic::file_digest(&path)? != file.id
    {
        return Err(Error::conflict("所选原件与入库内容不一致，请重新扫描"));
    }
    Ok(())
}
fn validate(db: &Connection, root: &Path, s: &Selection) -> Result<()> {
    if s.old.id == s.new.id {
        return Err(Error::bad("两份文件内容相同，无需换版"));
    }
    for f in [&s.old, &s.new] {
        check_ref(db, f)?;
        check_original(root, f)?;
    }
    Ok(())
}
struct Snapshot {
    old: Vec<Row>,
    new: Vec<Row>,
    handled: HashSet<Key>,
    signature: String,
    source_hash: String,
}
fn snapshot(db: &Connection, s: &Selection) -> Result<Snapshot> {
    check_ref(db, &s.old)?;
    check_ref(db, &s.new)?;
    let old = records(db, &s.old.id)?;
    let new = records(db, &s.new.id)?;
    let mut q=db.prepare_cached("SELECT kind,user_id,source_key FROM book_replacement_rows WHERE source=? AND target=? ORDER BY kind,user_id,source_key")?;
    let mut handled = HashSet::new();
    let mut hash = Sha256::new();
    hash.update(serde_json::to_vec(s).map_err(Error::internal)?);
    let old_digest = digest(&old);
    hash.update(&old_digest);
    hash.update(digest(&new));
    for row in q.query_map(params![s.old.id, s.new.id], |r| {
        Ok(Key {
            kind: r.get(0)?,
            uid: r.get(1)?,
            id: r.get(2)?,
        })
    })? {
        let key = row?;
        hash.update(serde_json::to_vec(&key).map_err(Error::internal)?);
        handled.insert(key);
    }
    static KEY: OnceLock<hmac::Key> = OnceLock::new();
    let key =
        KEY.get_or_init(|| hmac::Key::new(hmac::HMAC_SHA256, crate::auth::token().as_bytes()));
    let signature = hex::encode(hmac::sign(key, &hash.finalize()).as_ref());
    Ok(Snapshot {
        old,
        new,
        handled,
        signature,
        source_hash: hex::encode(old_digest),
    })
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Counts {
    copy: u64,
    existing: u64,
    missing: u64,
    ambiguous: u64,
    handled: u64,
    old_only: u64,
}
#[derive(Clone, Copy)]
enum Decision {
    Copy(Option<Span>),
    Existing,
    Missing,
    Ambiguous,
    Handled,
    OldOnly,
}
struct Planned {
    key: Key,
    decision: Decision,
}
struct Plan {
    rows: Vec<Planned>,
    counts: BTreeMap<String, Counts>,
    signature: String,
    source_hash: String,
}
fn plan(db: &Connection, s: &Selection, state: Snapshot) -> Result<Plan> {
    let requested = state
        .old
        .iter()
        .filter(|r| !state.handled.contains(&r.key))
        .filter_map(|r| r.at.map(|a| (a, r.quote.clone())))
        .collect();
    let mapped = edition_positions::locate(db, &s.old.id, &s.new.id, &requested)?;
    let pdf: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pdf_books WHERE book=?)",
        [&s.new.id],
        |r| r.get(0),
    )?;
    let mut occupied: HashSet<_> = state
        .new
        .iter()
        .map(|r| {
            (
                r.key.kind.clone(),
                r.key.uid,
                if matches!(r.key.kind.as_str(), "annotation" | "bookmark") {
                    r.at
                } else {
                    None
                },
            )
        })
        .collect();
    let existing_progress: HashSet<_> = state
        .new
        .iter()
        .filter(|r| matches!(r.key.kind.as_str(), "progress" | "history"))
        .map(|r| r.key.uid)
        .collect();
    let portable_progress: HashSet<_> = state
        .old
        .iter()
        .filter(|r| {
            r.key.kind == "progress"
                && !state.handled.contains(&r.key)
                && !existing_progress.contains(&r.key.uid)
                && r.at
                    .is_some_and(|a| matches!(mapped.get(&(a, String::new())), Some(Match::One(_))))
        })
        .map(|r| r.key.uid)
        .collect();
    let mut counts = BTreeMap::<String, Counts>::new();
    let mut rows = Vec::with_capacity(state.old.len());
    for r in state.old {
        let kind = r.key.kind.as_str();
        let decision = if state.handled.contains(&r.key) {
            Decision::Handled
        } else if kind == "pdf" && !pdf {
            Decision::OldOnly
        } else if matches!(kind, "history" | "progress") && existing_progress.contains(&r.key.uid) {
            Decision::Existing
        } else if kind == "history" && !portable_progress.contains(&r.key.uid) {
            Decision::OldOnly
        } else {
            let mapped_at = r.at.and_then(|a| mapped.get(&(a, r.quote)).copied());
            match mapped_at {
                Some(Match::Ambiguous) => Decision::Ambiguous,
                Some(Match::Missing) => Decision::Missing,
                _ => {
                    let target = if let Some(Match::One(a)) = mapped_at {
                        Some(a)
                    } else {
                        None
                    };
                    let slot = if matches!(kind, "annotation" | "bookmark") {
                        target
                    } else {
                        None
                    };
                    if kind == "history" || occupied.insert((kind.to_owned(), r.key.uid, slot)) {
                        Decision::Copy(target)
                    } else {
                        Decision::Existing
                    }
                }
            }
        };
        let count = counts.entry(kind.to_owned()).or_default();
        match decision {
            Decision::Copy(_) => count.copy += 1,
            Decision::Existing => count.existing += 1,
            Decision::Missing => count.missing += 1,
            Decision::Ambiguous => count.ambiguous += 1,
            Decision::Handled => count.handled += 1,
            Decision::OldOnly => count.old_only += 1,
        }
        rows.push(Planned {
            key: r.key,
            decision,
        });
    }
    Ok(Plan {
        rows,
        counts,
        signature: state.signature,
        source_hash: state.source_hash,
    })
}
fn copy(db: &Connection, s: &Selection, key: &Key, at: Option<Span>) -> Result<()> {
    let sql = match key.kind.as_str() {
        "shelf" => {
            "INSERT INTO shelf(user_id,book,added_at) SELECT user_id,?2,added_at FROM shelf WHERE book=?1 AND user_id=?3"
        }
        "mark" => {
            "INSERT INTO shelf_marks SELECT user_id,?2,mark,revision FROM shelf_marks WHERE book=?1 AND user_id=?3"
        }
        "opened" => {
            "INSERT INTO book_last_opened SELECT user_id,?2,opened_at FROM book_last_opened WHERE book=?1 AND user_id=?3"
        }
        "review" => {
            "INSERT INTO book_reviews SELECT user_id,?2,body,revision,updated_at FROM book_reviews WHERE book=?1 AND user_id=?3"
        }
        "pdf" => {
            "INSERT INTO pdf_preferences SELECT user_id,?2,mode FROM pdf_preferences WHERE book=?1 AND user_id=?3"
        }
        "progress" => {
            "INSERT INTO progress(user_id,book,page,revision,offset,updated_at) SELECT user_id,?2,?5,revision,?6,updated_at FROM progress WHERE book=?1 AND user_id=?3"
        }
        "history" => {
            "INSERT INTO progress_history(user_id,book,page,revision,offset,saved_at) SELECT user_id,?2,?5,revision,?6,saved_at FROM progress_history WHERE book=?1 AND user_id=?3 AND revision=?4"
        }
        "bookmark" => {
            "INSERT INTO bookmarks(user_id,book,page,offset,quote,created_at) SELECT user_id,?2,?5,?6,substr(p.body,?6+1,40),created_at FROM bookmarks JOIN pages p ON p.book=?2 AND p.number=?5 WHERE bookmarks.book=?1 AND user_id=?3 AND id=?4"
        }
        "annotation" => {
            "INSERT INTO annotations(user_id,book,page,offset,end_offset,quote,color,note,tags,revision,created_at,updated_at) SELECT user_id,?2,?5,?6,?7,quote,color,note,tags,revision,created_at,updated_at FROM annotations WHERE book=?1 AND user_id=?3 AND id=?4"
        }
        _ => return Err(Error::bad("未知记录类型")),
    };
    let mut statement = db.prepare_cached(sql)?;
    let values: [&dyn rusqlite::ToSql; 7] = [
        &s.old.id,
        &s.new.id,
        &key.uid,
        &key.id,
        &at.map(|p| p.page),
        &at.map(|p| p.offset),
        &at.map(|p| p.end),
    ];
    let count = statement.parameter_count();
    if statement.execute(&values[..count])? != 1 {
        return Err(stale());
    }
    Ok(())
}
fn stale() -> Error {
    Error::conflict("阅读记录或版本已变化，请重新预览后确认")
}
fn receipt(db: &Connection, input: &Confirm) -> Result<Option<Value>> {
    let s = &input.selection;
    let raw:Option<String>=db.query_row("SELECT summary FROM book_replacement_receipts WHERE token=? AND source=? AND target=? AND old_path=? AND new_path=?",params![input.token,s.old.id,s.new.id,s.old.path,s.new.path],|r|r.get(0)).optional()?;
    raw.map(|v| serde_json::from_str(&v).map_err(Error::internal))
        .transpose()
}
pub async fn preview(
    State(s): State<Store>,
    h: HeaderMap,
    Json(input): Json<Selection>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let root = s.books.clone();
    let gate = s.ingest.clone();
    s.work(move |db| {
        user(db, &key)?.require_admin()?;
        let _permit = gate
            .try_acquire()
            .map_err(|_| crate::library::ingest_busy())?;
        validate(db, &root, &input)?;
        let tx = db.transaction()?;
        let snapshot = snapshot(&tx, &input)?;
        let p = plan(&tx, &input, snapshot)?;
        Ok(Json(json!({"token":p.signature,"counts":p.counts})))
    })
    .await
}
pub async fn apply(
    State(s): State<Store>,
    h: HeaderMap,
    Json(input): Json<Confirm>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let root = s.books.clone();
    let gate = s.ingest.clone();
    s.work(move|db|{
        user(db,&key)?.require_admin()?;
        if let Some(saved)=receipt(db,&input)?{return Ok(Json(saved))}
        let _permit=gate.try_acquire().map_err(|_|crate::library::ingest_busy())?;
        let s=&input.selection;validate(db,&root,s)?;
        let p={
            let tx=db.transaction()?;
            let snapshot=snapshot(&tx,s)?;
            if snapshot.signature!=input.token{return Err(stale())}
            plan(&tx,s,snapshot)?
        };
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        user(&tx,&key)?.require_admin()?;
        if snapshot(&tx,s)?.signature!=p.signature{return Err(stale())}
        let summary=json!({"token":p.signature,"counts":p.counts,"applied":true});
        tx.execute("INSERT INTO book_replacement_receipts(token,source,target,old_path,new_path,summary,source_hash) VALUES(?,?,?,?,?,?,?)",
            params![p.signature,s.old.id,s.new.id,s.old.path,s.new.path,summary.to_string(),p.source_hash])?;
        for row in p.rows{
            match row.decision{Decision::Copy(at)=>copy(&tx,s,&row.key,at)?,Decision::Existing=>(),_=>continue}
            tx.execute("INSERT INTO book_replacement_rows VALUES(?,?,?,?,?,?)",params![s.old.id,s.new.id,row.key.kind,row.key.uid,row.key.id,p.signature])?;
        }
        tx.commit()?;Ok(Json(summary))
    }).await
}
pub async fn archive(
    State(s): State<Store>,
    h: HeaderMap,
    Json(input): Json<Confirm>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let paths = s.clone();
    s.work(move |db| {
        user(db, &key)?.require_admin()?;
        let _permit = paths
            .ingest
            .try_acquire()
            .map_err(|_| crate::library::ingest_busy())?;
        let s = &input.selection;
        if receipt(db, &input)?.is_none() {
            return Err(stale());
        }
        let job: Option<String> = db.query_row(
            "SELECT archive_job FROM book_replacement_receipts WHERE token=?",
            [&input.token],
            |r| r.get(0),
        )?;
        if let Some(id) = job {
            let trashed: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM original_jobs WHERE id=? AND state='trashed')",
                [&id],
                |r| r.get(0),
            )?;
            if trashed {
                return Ok(Json(json!({"id":id,"operation":"trash"})));
            }
            return Err(Error::conflict(
                "这份原件已经处理，请在原件管理中查看当前状态",
            ));
        }
        validate(db, &paths.books, s)?;
        originals::archive_book(
            db,
            &paths,
            &key,
            s.old.path.clone(),
            s.old.id.clone(),
            &input.token,
        )
    })
    .await
}

pub(crate) fn bind_archive(db: &Connection, token: &str, source: &str, job: &str) -> Result<()> {
    let hash = hex::encode(digest(&records(db, source)?));
    if db.execute("UPDATE book_replacement_receipts SET archive_job=? WHERE token=? AND source=? AND source_hash=? AND archive_job IS NULL",params![job,token,source,hash])?!=1{return Err(stale())}
    Ok(())
}
