use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShelfSettings {
    auto_shelf: bool,
}

pub async fn settings(
    State(store): State<Store>,
    headers: HeaderMap,
) -> Result<Json<ShelfSettings>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            user(db, &key)?.require_admin()?;
            let auto_shelf = db.query_row(
                "SELECT auto_shelf FROM book_upload_settings WHERE singleton=1",
                [],
                |r| r.get(0),
            )?;
            Ok(Json(ShelfSettings { auto_shelf }))
        })
        .await
}

pub async fn configure(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<ShelfSettings>,
) -> Result<Json<ShelfSettings>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            tx.execute(
                "UPDATE book_upload_settings SET auto_shelf=? WHERE singleton=1",
                [input.auto_shelf],
            )?;
            tx.commit()?;
            Ok(Json(input))
        })
        .await
}

fn valid_path(path: &str) -> bool {
    path.is_empty()
        || (!path.contains('\0')
            && path
                .split('/')
                .all(|c| !c.is_empty() && c != "." && c != ".."))
}

// With BINARY collation all children of "a" fall in ["a/", "a0").
// A missing upper bound includes every text key in the root. A percent sign in a name is literal.
fn bounds(path: &str) -> (String, Option<String>) {
    if path.is_empty() {
        (String::new(), None)
    } else {
        (format!("{path}/"), Some(format!("{path}0")))
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Directory {
    path: String,
    offset: u32,
}
const PAGE: usize = 100;

pub async fn directory(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(query): Query<Directory>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    if !valid_path(&query.path) {
        return Err(Error::bad("目录路径无效"));
    }
    store.work(move |db| {
        let uid = user(db, &key)?.id;
        crate::file_organizer::browse(db, uid)?;
        let (prefix, end) = bounds(&query.path);
        let mut statement = db.prepare(
            "WITH children AS (
                SELECT substr(path,length(?1)+1) AS tail,book FROM shared_locations
                WHERE path>=?1 AND path<coalesce(?2,x'ff')
            ), entries AS (
                SELECT CASE WHEN instr(tail,'/')>0 THEN substr(tail,1,instr(tail,'/')-1) ELSE tail END AS name,
                       instr(tail,'/')>0 AS folder,book FROM children
            )
            SELECT name,folder,CASE WHEN folder=0 THEN min(e.book) END,
                   count(DISTINCT e.book), count(DISTINCT s.book)
            FROM entries e LEFT JOIN shelf s ON s.user_id=?3 AND s.book=e.book
            GROUP BY name,folder ORDER BY folder DESC,name COLLATE NOCASE,name
            LIMIT ?4 OFFSET ?5"
        )?;
        let rows = statement.query_map(params![prefix, end, uid, (PAGE + 1) as u32, query.offset], |r| {
            let name: String = r.get(0)?;
            Ok(json!({
                "path": format!("{prefix}{name}"),
                "name": name,
                "folder": r.get::<_, bool>(1)?,
                "book": r.get::<_, Option<String>>(2)?,
                "books": r.get::<_, i64>(3)?,
                "onShelf": r.get::<_, i64>(4)?
            }))
        })?;
        let mut entries = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let more = entries.len() > PAGE;
        entries.truncate(PAGE);
        Ok(Json(json!({"entries": entries, "more": more, "offset": query.offset, "limit": PAGE})))
    }).await
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ShelfAction {
    #[serde(alias = "unhide")]
    Add,
    #[serde(alias = "hide")]
    Remove,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Batch {
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    book_ids: Vec<String>,
    action: ShelfAction,
}

pub async fn change_shelf(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(batch): Json<Batch>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    if !(1..=500).contains(&(batch.paths.len() + batch.book_ids.len())) {
        return Err(Error::bad("每批可选择 1 至 500 个目录或书籍"));
    }
    store.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid = user(&tx, &key)?.id;
        crate::file_organizer::browse(&tx, uid)?;
        tx.execute("CREATE TEMP TABLE shelf_selection(book TEXT PRIMARY KEY) WITHOUT ROWID", [])?;
        let mut failed = Vec::new();
        {
            // The conflict update keeps the matched count positive when two selections overlap.
            let mut select_path = tx.prepare(
                "INSERT INTO shelf_selection SELECT DISTINCT book FROM shared_locations
                 WHERE path=?1 OR (path>=?2 AND path<coalesce(?3,x'ff'))
                 ON CONFLICT(book) DO UPDATE SET book=excluded.book"
            )?;
            for path in batch.paths {
                let (prefix, end) = bounds(&path);
                if !valid_path(&path) || select_path.execute(params![path, prefix, end])? == 0 {
                    failed.push(json!({"path": path, "reason": "未找到已入库的书籍"}));
                }
            }
            let mut select_id = tx.prepare(
                "INSERT INTO shelf_selection SELECT book FROM book_access WHERE book=?1 AND owner IN(0,?2) LIMIT 1
                 ON CONFLICT(book) DO UPDATE SET book=excluded.book"
            )?;
            for id in batch.book_ids {
                if select_id.execute(params![id,uid])? == 0 {
                    failed.push(json!({"bookId": id, "reason": "书籍当前不可用"}));
                }
            }
        }
        let applied: i64 = tx.query_row("SELECT count(*) FROM shelf_selection", [], |r| r.get(0))?;
        let changed = if batch.action == ShelfAction::Add {
            tx.execute("INSERT OR IGNORE INTO shelf(user_id,book) SELECT ?,book FROM shelf_selection", [uid])?
        } else {
            tx.execute("DELETE FROM shelf WHERE user_id=? AND book IN (SELECT book FROM shelf_selection)", [uid])?
        };
        tx.execute("DROP TABLE shelf_selection", [])?;
        tx.commit()?;
        Ok(Json(json!({"applied": applied, "changed": changed, "failed": failed})))
    }).await
}
