use crate::metadata::CATALOG;
use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mark {
    Want,
    Reading,
    Finished,
}

impl Mark {
    fn name(self) -> &'static str {
        match self {
            Self::Want => "want",
            Self::Reading => "reading",
            Self::Finished => "finished",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    #[serde(deserialize_with = "Option::deserialize")]
    mark: Option<Mark>,
    revision: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfState {
    on_shelf: bool,
    mark: Option<String>,
    revision: i64,
    effective: Option<String>,
    progress: Option<f64>,
    added_at: Option<i64>,
    added_order: Option<i64>,
    last_read_at: Option<i64>,
}

// Both the full reading record and the narrow filter scan use this expression.
// b = catalog, p = progress and w = the page span.
macro_rules! progress_fraction {
    () => {
        "CASE
      WHEN p.page IS NULL THEN NULL
      WHEN w.total>0 THEN (w.start_units + w.units*MIN(1.0,1.0*p.offset/MAX(1,w.units-1))) / w.total
      WHEN b.format='pdf' THEN (p.page + MIN(1.0,1.0*p.offset/MAX(1,w.units-1))) / b.pages
      ELSE 1.0*p.page/b.pages
    END"
    };
}
const BOOKS: &str = concat!("SELECT b.id,b.title,b.format,b.pages,p.page,s.book IS NOT NULL,m.mark,
    coalesce(m.revision,0),
    ",progress_fraction!(),",s.added_at,s.rowid,CASE WHEN v.opened_at IS NULL THEN p.updated_at
                               ELSE MAX(v.opened_at,COALESCE(p.updated_at,0)) END,
    json_remove(b.fields,'$.description','$.isbn','$.publisher','$.pubdate','$.language','$.title'),
    coalesce(choice.image,base.image),choice.image IS NOT NULL,coalesce(choice.revision,0),
    b.format IN ('epub','kindle','cbz','comic-dir') AND base.book IS NULL AND choice.image IS NULL,
    (SELECT j.key FROM epub_layouts e,json_each(e.page_order) j WHERE e.book=b.id AND j.value=p.page) AS display_page,
    (SELECT image_y FROM comic_positions cp WHERE cp.user_id=?1 AND cp.book=b.id AND cp.revision=p.revision),
    row_number() OVER (ORDER BY (SELECT rowid FROM books WHERE id=b.id)),coalesce(p.revision,0)
    FROM catalog b
    LEFT JOIN book_source_covers base ON base.book=b.id
    LEFT JOIN book_cover_choices choice ON choice.book=b.id AND choice.scope=0 LEFT JOIN shelf s ON s.book=b.id AND s.user_id=?1
    LEFT JOIN shelf_marks m ON m.book=b.id AND m.user_id=?1
    LEFT JOIN progress p ON p.book=b.id AND p.user_id=?1
    LEFT JOIN book_last_opened v ON v.book=b.id AND v.user_id=?1
    LEFT JOIN reading_spans w ON w.book=b.id AND w.page=p.page");

pub(crate) mod picks;
mod summaries;
mod volumes;

fn effective_mark(
    on_shelf: bool,
    mark: Option<&str>,
    fraction: Option<f64>,
    page: Option<i64>,
) -> Option<&str> {
    if !on_shelf {
        None
    } else {
        match mark {
            Some(explicit @ ("reading" | "finished")) => Some(explicit),
            _ if fraction.is_some_and(|p| p >= 0.99) => Some("finished"),
            _ if fraction.is_some_and(|p| p > 0.0) || (fraction.is_none() && page.is_some()) => {
                Some("reading")
            }
            other => other,
        }
    }
}

// The offline directory needs the meaning of each mark, never another
// episode's page, notes, or reading time. "Reading" without a position
// prevents a gap but does not advance the last known issue.
pub(crate) fn comic_states(
    db: &Connection,
    uid: i64,
) -> Result<std::collections::HashMap<String, char>> {
    let fraction = progress_fraction!();
    let mut query = db.prepare(&format!(
        "WITH tracked AS (SELECT book FROM progress WHERE user_id=?1
                           UNION SELECT book FROM shelf_marks WHERE user_id=?1)
         SELECT b.id,p.page,s.book IS NOT NULL,m.mark,{fraction}
         FROM tracked t JOIN books b ON b.id=t.book
         LEFT JOIN progress p ON p.book=b.id AND p.user_id=?1
         LEFT JOIN shelf s ON s.book=b.id AND s.user_id=?1
         LEFT JOIN shelf_marks m ON m.book=b.id AND m.user_id=?1
         LEFT JOIN reading_spans w ON w.book=b.id AND w.page=p.page
         WHERE b.format IN ('pdf','cbz','comic-dir')"
    ))?;
    let mut result = std::collections::HashMap::new();
    let mut rows = query.query([uid])?;
    while let Some(row) = rows.next()? {
        let page = row.get(1)?;
        let mark: Option<String> = row.get(3)?;
        let mark = mark.as_deref();
        let effective = effective_mark(row.get(2)?, mark, row.get(4)?, page);
        let state = if mark == Some("finished") || effective == Some("finished") {
            'f'
        } else if page.is_some() {
            'p'
        } else if mark == Some("reading") {
            'r'
        } else {
            continue;
        };
        result.insert(row.get(0)?, state);
    }
    Ok(result)
}

fn state(r: &Row<'_>) -> rusqlite::Result<ShelfState> {
    let page: Option<i64> = r.get(4)?;
    let on_shelf: bool = r.get(5)?;
    let mark: Option<String> = r.get(6)?;
    let fraction: Option<f64> = r.get(8)?;
    let effective = effective_mark(on_shelf, mark.as_deref(), fraction, page).map(str::to_owned);
    Ok(ShelfState {
        on_shelf,
        effective,
        mark,
        revision: r.get(7)?,
        progress: fraction,
        added_at: r.get(9)?,
        added_order: r.get(10)?,
        last_read_at: r.get(11)?,
    })
}

pub fn snapshot(db: &Connection, uid: i64, book: &str) -> Result<ShelfState> {
    db.query_row(
        &format!("{CATALOG} {BOOKS} WHERE b.id=?2"),
        params![uid, book],
        state,
    )
    .optional()?
    .ok_or_else(|| Error(StatusCode::NOT_FOUND, "未找到这本书".into()))
}

#[derive(Deserialize)]
pub struct ListOptions {
    view: Option<String>,
    only: Option<String>,
    recovery: Option<u8>,
    preview: Option<u32>,
    #[serde(rename = "shelfMode")]
    shelf_mode: Option<String>,
    compact: Option<u8>,
    summaries: Option<u8>,
    volume: Option<u32>,
    picking: Option<u8>,
    order: Option<String>,
    anchor: Option<String>,
    kind: Option<String>,
    reading: Option<u8>,
    status: Option<String>,
    member: Option<String>,
    direction: Option<String>,
    group: Option<String>,
    facets: Option<u8>,
    facet: Option<String>,
    #[serde(rename = "facetPage")]
    facet_page: Option<u32>,
    author: Option<String>,
    authors: Option<u32>,
    inspect: Option<u8>,
    pick: Option<u32>,
    query: Option<String>,
    selected: Option<String>,
    revision: Option<String>,
}

// Keep the complete set of layout choices and series first. They must not
// consume the 24 independent slots needed by Recent, even when every visible
// shortcut is hidden or hundreds of issues have been read more recently.
fn recent(db: &Connection, uid: i64) -> Result<String> {
    let (revision, layout) = crate::home_layout::load(db, uid)?;
    let (pinned, hidden) = layout.reading_priority()?;
    db.execute(
        "INSERT OR IGNORE INTO home_books
         SELECT book FROM progress WHERE user_id=?1 AND book IN
           (SELECT value FROM json_each(?2) UNION ALL SELECT value FROM json_each(?3))",
        params![uid, pinned, hidden],
    )?;
    // Match the stable client sort on lastReadAt, then catalogue title and ID.
    // Keep the newest checkpoint even if marked finished, so the background
    // home refresh can tell that the client has already seen it.
    let mut q = db.prepare(&format!(
        "{CATALOG} SELECT p.book,m.mark IS 'finished'
         FROM progress p JOIN catalog b ON b.id=p.book
         LEFT JOIN shelf_marks m ON m.book=p.book AND m.user_id=?1
         LEFT JOIN book_last_opened v ON v.book=p.book AND v.user_id=?1
         WHERE p.user_id=?1 AND p.book NOT IN (SELECT id FROM home_books)
           AND EXISTS (SELECT 1 FROM book_access WHERE book=p.book AND owner IN(0,?1))
         ORDER BY MAX(COALESCE(v.opened_at,0),p.updated_at) DESC,b.title,b.id"
    ))?;
    let mut rows = q.query([uid])?;
    let mut keep = Vec::new();
    let mut slots = 24;
    while let Some(row) = rows.next()? {
        if !row.get::<_, bool>(1)? {
            slots -= 1;
        } else if !keep.is_empty() {
            continue;
        }
        keep.push(row.get::<_, String>(0)?);
        if slots == 0 {
            break;
        }
    }
    drop(rows);
    let mut add = db.prepare("INSERT INTO home_books VALUES (?)")?;
    for id in keep {
        add.execute([id])?;
    }
    Ok(revision)
}

// A long series still needs every chapter for picking, shelf grouping and
// resuming. Send the repeated field names once and reference each book by its
// row in this response only. Durable identifiers always remain strings.
fn pack_gallery(result: &mut Value, books: &mut [Value]) {
    let Some(groups) = result["series"].as_array_mut().filter(|g| !g.is_empty()) else {
        return;
    };
    let ids: std::collections::HashMap<_, _> = books
        .iter()
        .enumerate()
        .filter_map(|(i, b)| Some((b["id"].as_str()?, i)))
        .collect();
    for group in groups {
        if let Some(chapters) = group["chapters"].as_array_mut() {
            for chapter in chapters {
                if let Some(i) = chapter["book"].as_str().and_then(|id| ids.get(id)) {
                    chapter["book"] = json!(i);
                }
            }
        }
    }
    // Optional fields can vary. Leave any row with a different shape intact.
    for field in ["shelf", "cover", "book"] {
        let mut keys: Vec<String> = Vec::new();
        for book in books.iter_mut() {
            let cell = if field == "book" {
                book
            } else {
                &mut book[field]
            };
            let Some(object) = cell.as_object() else {
                continue;
            };
            if keys.is_empty() {
                keys.extend(object.keys().cloned());
            }
            if object.keys().eq(keys.iter())
                && let Value::Object(map) = cell.take()
            {
                *cell = Value::Array(map.into_iter().map(|(_, value)| value).collect());
            }
        }
        result["columns"][field] = json!(keys);
    }
}

// The home page displays twelve new works. Select the IDs first, before the
// cover, layout, metadata and progress joins. Keep all checks on the same
// connection as the account-specific hidden-file views.
fn home(
    db: &Connection,
    uid: i64,
    recovery: bool,
    compact: bool,
    series: Vec<crate::comic_series::Series>,
) -> Result<(Vec<crate::comic_series::Series>, Option<String>)> {
    db.execute_batch("CREATE TEMP TABLE home_books(id TEXT PRIMARY KEY) WITHOUT ROWID")?;
    {
        let mut add = db.prepare("INSERT OR IGNORE INTO home_books VALUES (?)")?;
        for group in &series {
            for id in group.members() {
                add.execute([id])?;
            }
        }
    }
    // The series and folded preview volumes are already present. Fetch the
    // newest twelve *other* books, even if a long series was imported last.
    // Check visibility before LIMIT, including private OPDS copies.
    db.execute(
        "INSERT INTO home_books
         SELECT x.id FROM books x WHERE x.id NOT IN (SELECT id FROM home_books)
         AND EXISTS (SELECT 1 FROM book_access WHERE book=x.id AND owner IN(0,?1))
         ORDER BY x.rowid DESC LIMIT 12",
        [uid],
    )?;
    if !series.is_empty() {
        // An older standalone work can have the same title as a new series.
        // Keep a representative so the arrival card still names the folder.
        let titles: Vec<_> = series.iter().map(|s| s.name()).collect();
        db.execute(
            &format!(
                "{CATALOG} INSERT OR IGNORE INTO home_books
             SELECT MIN(b.id) FROM catalog b WHERE b.title IN (SELECT value FROM json_each(?2))
             AND b.id NOT IN (SELECT id FROM home_books)
             AND EXISTS (SELECT 1 FROM book_access WHERE book=b.id AND owner IN(0,?1))
             GROUP BY b.title"
            ),
            params![uid, json!(titles).to_string()],
        )?;
    }
    let revision = if compact {
        Some(recent(db, uid)?)
    } else {
        db.execute(
            "INSERT OR IGNORE INTO home_books SELECT book FROM progress WHERE user_id=?1",
            [uid],
        )?;
        None
    };
    if recovery {
        // A pending offline strip checkpoint can predate its first server
        // progress row. Don't send any local identifiers to discover it.
        db.execute(
            "INSERT OR IGNORE INTO home_books SELECT id FROM books
             WHERE format IN ('pdf','cbz','comic-dir')",
            [],
        )?;
    }
    Ok((series, revision))
}

// Home always includes recent books, complete series, and recovery candidates.
// Only independent shelf entries can be omitted. For each skipped run report
// its position among the returned shelf rows and its offset among independent
// books. The client can then collapse series and move reading shortcuts without
// sending a list of every title or ID to the phone.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShelfGap {
    before: usize,
    offset: usize,
    count: usize,
}

fn shelf_batch(db: &Connection, uid: i64, focus: u32) -> Result<Vec<ShelfGap>> {
    // Match personalShelf.arrange's default ordering, including older records
    // without an added_at and batches added in the same millisecond.
    let mut q = db.prepare(
        "SELECT s.book,h.id IS NOT NULL FROM shelf s LEFT JOIN home_books h ON h.id=s.book
         WHERE s.user_id=?1 AND EXISTS
           (SELECT 1 FROM book_access WHERE book=s.book AND owner IN(0,?1))
         ORDER BY s.added_at DESC,s.rowid DESC",
    )?;
    let mut rows = q.query([uid])?;
    let mut keep = Vec::new();
    let mut batch = ShelfBatch::new(focus);
    while let Some(row) = rows.next()? {
        let present: bool = row.get(1)?;
        if batch.retain(present) && !present {
            keep.push(row.get::<_, String>(0)?);
        }
    }
    let mut add = db.prepare("INSERT INTO home_books VALUES (?)")?;
    for id in keep {
        add.execute([id])?;
    }
    Ok(batch.gaps)
}

// Always include the opening rows and a movable window around the requested
// independent entry. Recent shortcuts and whole series are already resident.
// For custom sorts the counters refer to grouped works, not individual files.
struct ShelfBatch {
    start: usize,
    before: usize,
    offset: usize,
    gaps: Vec<ShelfGap>,
}

impl ShelfBatch {
    fn new(focus: u32) -> Self {
        Self {
            start: (focus as usize).saturating_sub(24).max(24),
            before: 0,
            offset: 0,
            gaps: Vec::new(),
        }
    }

    fn retain(&mut self, present: bool) -> bool {
        let offset = self.offset;
        self.offset += usize::from(!present);
        if present || offset < 24 || (self.start..self.start.saturating_add(48)).contains(&offset) {
            self.before += 1;
            return true;
        }
        if let Some(gap) = self.gaps.last_mut().filter(|g| g.before == self.before) {
            gap.count += 1;
        } else {
            self.gaps.push(ShelfGap {
                before: self.before,
                offset,
                count: 1,
            });
        }
        false
    }
}

pub async fn list(
    State(store): State<Store>,
    Query(options): Query<ListOptions>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            if options.view.as_deref() == Some("picker")
                && let Some(page) = options.pick
            {
                let (revision, _) = crate::file_organizer::settings(&tx, uid)?;
                if options.revision.is_some_and(|old| old != revision) {
                    return Err(Error::conflict("文件分组已变化，请重新选书。"));
                }
                let mut data = crate::title_picker::page(
                    &tx, uid, None, page,
                    options.query.as_deref().unwrap_or_default(),
                    options.selected.as_deref().unwrap_or_default(),
                )?;
                data["revision"] = json!(revision);
                return Ok(Json(data));
            }
            crate::file_organizer::browse(&tx, uid)?;
            if options.view.as_deref() == Some("library") && let Some(page)=options.authors {
                return volumes::authors(&tx, uid, page, options.query.as_deref().unwrap_or_default()).map(Json);
            }
            let mut options = options;
            let personal = options.view.as_deref() == Some("home");
            let directory = options.view.as_deref() == Some("directory");
            let summarize = personal && options.summaries == Some(1) && options.compact == Some(1)
                && options.preview.is_some() && options.volume.is_none() && options.only.is_none()
                && options.recovery != Some(1);
            let mut ordered = options.shelf_mode.is_some();
            if ordered && (!personal || !matches!(options.shelf_mode.as_deref(), Some("list" | "covers"))
                || options.preview.is_none() || options.compact != Some(1)
                || options.volume.is_some() || options.picking.is_some() || options.inspect.is_some()
                || options.facets.is_some() || options.only.is_some()
                || options.query.is_some() || options.kind.is_some() || options.status.is_some()
                || options.author.is_some() || options.member.is_some() || options.group.is_some()
                || options.reading.is_some()) {
                return Err(Error::bad("请检查首页书架的显示方式和排序参数。"));
            }
            if personal && options.facets == Some(1) {
                return volumes::facets(&tx, uid, &options).map(Json);
            }
            let mut gallery = None;
            let mut window = None;
            let mut partial = false;
            let mut gaps = Vec::new();
            let mut args = vec![rusqlite::types::Value::Integer(uid)];
            let scope = if directory {
                let id = options.only.as_deref().ok_or_else(||Error::bad("请选择漫画"))?;
                let group = summaries::directory(&tx, uid, id)?;
                gallery = Some((vec![group], None));
                "b.id IN (SELECT id FROM home_books) AND"
            } else if let Some(id) = options.only {
                args.push(rusqlite::types::Value::Text(id));
                "b.id=?2 AND"
            } else if personal || options.view.as_deref() == Some("library") {
                let mut series = crate::comic_series::home_gallery(&tx, uid)?;
                if let Some(page) = options.volume {
                    window = volumes::select(&tx, uid, &options, page, &mut series)?;
                    if options.inspect == Some(1) {
                        return Ok(Json(window.ok_or_else(|| Error::internal("missing filter count"))?));
                    }
                }
                if !personal || window.is_some() {
                    gallery = Some((series, None));
                    if window.is_some() { "b.id IN (SELECT id FROM volume_books) AND" } else { "" }
                } else {
                    let compact = options.compact == Some(1) && options.preview.is_some();
                    let (mut groups, revision) = home(&tx, uid, options.recovery == Some(1), compact, series)?;
                    if let Some(focus) = options.preview {
                        // Once chapters can be omitted, file offsets no longer describe
                        // positions on the shelf. Use the grouped cover window instead.
                        let long=summarize && groups.iter().any(|g|g.chapters.len()>summaries::LIMIT);
                        if long && !ordered {
                            ordered=true;
                            options.shelf_mode=Some("covers".into());
                        }
                        if ordered {
                            // Keep Recent, arrivals and the complete comic directory even
                            // when no work on the chosen page refers to them.
                            window = volumes::select(&tx, uid, &options, focus, &mut groups)?;
                            if window.is_none() {
                                tx.execute("INSERT OR IGNORE INTO home_books SELECT book FROM shelf WHERE user_id=?1", [uid])?;
                            }
                        } else {
                            gaps = shelf_batch(&tx, uid, focus)?;
                        }
                        if compact {
                            partial = tx.query_row(
                                "SELECT EXISTS (SELECT 1 FROM progress p WHERE user_id=?1
                                 AND p.book NOT IN (SELECT id FROM home_books)
                                 AND EXISTS (SELECT 1 FROM book_access WHERE book=p.book AND owner IN(0,?1)))",
                                [uid], |row|row.get(0))?;
                        }
                    } else {
                        tx.execute(
                            "INSERT OR IGNORE INTO home_books SELECT book FROM shelf WHERE user_id=?1",
                            [uid],
                        )?;
                    }
                    gallery = Some((groups, revision));
                    "b.id IN (SELECT id FROM home_books) AND"
                }
            } else {
                ""
            };
            let mut result=Value::Null;
            let mut ranks=Vec::new();
            if let Some((series,revision))=gallery {
                result = json!({ "series": series });
                if !gaps.is_empty() {
                    result["shelfGaps"] = json!(gaps);
                }
                if let Some(revision) = revision {
                    result["layoutRevision"]=json!(revision);
                    result["historyPartial"]=json!(partial);
                }
                if ordered {
                    // A null value explicitly signals a complete, small shelf.
                    result["shelfWindow"] = window.unwrap_or(Value::Null);
                } else if let Some(window) = window {
                    result["volume"] = window;
                }
                if summarize {
                    ranks=summaries::project(&tx,uid,&mut result)?;
                }
            }
            let mut q = tx.prepare(&format!(
                "{CATALOG} {BOOKS} WHERE {scope}
                 EXISTS (SELECT 1 FROM book_access WHERE book=b.id AND owner IN(0,?1)) ORDER BY b.title,b.id"
            ))?;
            let rows = q.query_map(rusqlite::params_from_iter(args), |r| {
                let shelf = state(r)?;
                let rank=r.get::<_,u32>(19)? as usize;
                let order=if ranks.is_empty(){rank}else{
                    *ranks.get(rank-1).ok_or(rusqlite::Error::InvalidQuery)?
                };
                let metadata: Value = crate::metadata::decode(r.get(12)?)?;
                Ok(json!({
                    "id": r.get::<_,String>(0)?, "title": r.get::<_,String>(1)?,
                    "format": r.get::<_,String>(2)?, "pages": r.get::<_,u32>(3)?,
                    "page": r.get::<_,Option<u32>>(4)?, "displayPage":r.get::<_,Option<u32>>(17)?,
                    "progressRevision":r.get::<_, i64>(20)?,
                    "libraryOrder":order, "imageY":r.get::<_,Option<u32>>(18)?, "onShelf": shelf.on_shelf, "shelf": shelf, "metadata":metadata, "cover":crate::covers::row_state(r,13)?
                }))
            })?;
            let mut books = rows.collect::<rusqlite::Result<Vec<_>>>()?;
            drop(q);
            if result.is_null(){
                tx.commit()?;
                return Ok(Json(Value::Array(books)));
            }
            if directory {
                summaries::check(&result["series"][0],&books,options.revision.as_deref())?;
            }
            tx.commit()?;
            if directory || result.get("volume").is_some() || options.view.as_deref() == Some("library") || result.get("layoutRevision").is_some() {
                pack_gallery(&mut result, &mut books);
            }
            result["books"] = Value::Array(books);
            Ok(Json(result))
        })
        .await
}

pub async fn set(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
    input: std::result::Result<Json<Edit>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<ShelfState>> {
    let key = session(&headers)?;
    let Json(edit) = input.map_err(|e| Error(e.status(), "请提供有效的阅读标记和修订号".into()))?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            crate::library::available(&tx, uid, &book)?;
            let current = snapshot(&tx, uid, &book)?;
            if !current.on_shelf {
                return Err(Error(
                    StatusCode::NOT_FOUND,
                    "请先把书加入自己的书架".into(),
                ));
            }
            let mark = edit.mark.map(Mark::name);
            if edit.revision < 0 || edit.revision > current.revision {
                return Err(Error::conflict("状态版本不符，请刷新书架"));
            }
            if current.mark.as_deref() == mark {
                return Ok(Json(current));
            }
            if current.revision != edit.revision {
                return Err(Error::conflict("另一设备已修改阅读标记，请先核对最新状态"));
            }
            tx.execute(
                "INSERT INTO shelf_marks(user_id,book,mark,revision) VALUES(?,?,?,1)
                    ON CONFLICT(user_id,book) DO UPDATE SET mark=excluded.mark,revision=revision+1",
                params![uid, book, mark],
            )?;
            let saved = snapshot(&tx, uid, &book)?;
            tx.commit()?;
            Ok(Json(saved))
        })
        .await
}

pub async fn get(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
) -> Result<Json<ShelfState>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            crate::library::available(db, uid, &book)?;
            Ok(Json(snapshot(db, uid, &book)?))
        })
        .await
}

// Persist scalar counts once so listing shelves never has to read chapter bodies.
pub fn measure_book(db: &Connection, book: &str, format: &str) -> Result<()> {
    if !matches!(format, "txt" | "epub" | "kindle" | "pdf") {
        return Ok(());
    }
    let weighted = matches!(format, "txt" | "epub" | "kindle");
    let mut query = db.prepare("SELECT number,body FROM pages WHERE book=? ORDER BY number")?;
    let mut pages = query.query([book])?;
    let mut insert =
        db.prepare("INSERT INTO reading_spans(book,page,units,start_units) VALUES(?,?,?,?)")?;
    let mut total: i64 = 0;
    while let Some(row) = pages.next()? {
        let page: i64 = row.get(0)?;
        let body = row.get_ref(1)?.as_str().map_err(Error::internal)?;
        let units = body.chars().count().max(1) as i64;
        insert.execute(params![book, page, units, total])?;
        if weighted {
            total += units;
        }
    }
    if weighted {
        db.execute(
            "UPDATE reading_spans SET total=? WHERE book=?",
            params![total, book],
        )?;
    }
    Ok(())
}

pub fn measure_existing(db: &Connection) -> Result<()> {
    let mut q =
        db.prepare("SELECT id,format FROM books WHERE format IN ('txt','epub','kindle','pdf')")?;
    let mut books = q.query([])?;
    while let Some(row) = books.next()? {
        measure_book(
            db,
            row.get_ref(0)?.as_str().map_err(Error::internal)?,
            row.get_ref(1)?.as_str().map_err(Error::internal)?,
        )?;
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct Opened {
    at: i64,
}
pub async fn opened(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
    Json(event): Json<Opened>,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            crate::library::available(&tx, uid, &book)?;
            if event.at <= 0 {
                return Err(Error::bad("阅读时间无效"));
            }
            tx.execute(
                "INSERT INTO book_last_opened(user_id,book,opened_at)
            VALUES(?,?,MIN(?,CAST(unixepoch('subsec')*1000 AS INTEGER)))
            ON CONFLICT(user_id,book) DO UPDATE SET opened_at=MAX(opened_at,excluded.opened_at)",
                params![uid, book, event.at],
            )?;
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
