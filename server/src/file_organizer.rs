//! The file browser groups stable catalog items. It never changes a path,
//! modifies shared metadata or grants access to an original.
mod comics;
pub(crate) mod copies;
pub(crate) mod downloads;
pub(crate) mod intake;
pub(crate) mod playback;

use crate::{
    auth::{preference_owner, session, user},
    db::{Error, Result, Store},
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

// Store::work opens a fresh connection for a single request. Only install these
// views in browsing queries, before grouping, counting and limiting results.
// Direct playback, original management and offline copies retain their usual
// access checks. Main-schema views don't resolve names through the temp schema,
// so scope the derived catalogs used by search as well as their base tables.
pub(crate) fn browse(db: &Connection, uid: i64) -> Result<()> {
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM organizer_omitted WHERE owner=?)",
        [uid],
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(());
    }
    db.execute_batch(
        "CREATE TEMP TABLE omitted(kind TEXT,item TEXT,PRIMARY KEY(kind,item)) WITHOUT ROWID",
    )?;
    db.execute(
        "INSERT OR IGNORE INTO omitted SELECT kind,item FROM organizer_omitted WHERE owner=?",
        [uid],
    )?;
    db.execute_batch("
      CREATE TEMP VIEW books AS SELECT b.*,b.rowid AS rowid FROM main.books b
        WHERE NOT EXISTS (SELECT 1 FROM omitted WHERE kind='books' AND item=b.id);
      CREATE TEMP VIEW book_access AS SELECT b.* FROM main.book_access b
        WHERE NOT EXISTS (SELECT 1 FROM omitted WHERE kind='books' AND item=b.book);
      CREATE TEMP VIEW shared_locations AS SELECT b.* FROM main.shared_locations b
        WHERE NOT EXISTS (SELECT 1 FROM omitted WHERE kind='books' AND item=b.book);
      CREATE TEMP VIEW videos AS SELECT v.*,v.rowid AS rowid FROM main.videos v
        WHERE NOT EXISTS (SELECT 1 FROM omitted WHERE kind='videos' AND item=v.id);
      CREATE TEMP VIEW video_editions AS SELECT v.* FROM main.video_editions v
        WHERE NOT EXISTS (SELECT 1 FROM omitted WHERE kind='videos' AND item=v.id);
      CREATE TEMP VIEW video_files AS SELECT v.*,v.rowid AS rowid FROM main.video_files v
        WHERE NOT EXISTS (SELECT 1 FROM omitted WHERE kind='videos' AND item=v.video);
      CREATE TEMP VIEW audio_chapters AS SELECT c.*,c.rowid AS rowid FROM main.audio_chapters c
        WHERE NOT EXISTS (SELECT 1 FROM omitted WHERE kind IN ('music','audiobooks') AND item=c.id);
      CREATE TEMP VIEW audio_display AS SELECT c.* FROM main.audio_display c
        WHERE NOT EXISTS (SELECT 1 FROM omitted WHERE kind IN ('music','audiobooks') AND item=c.id);
      CREATE TEMP VIEW audio_progress AS SELECT p.* FROM main.audio_progress p
        WHERE NOT EXISTS (SELECT 1 FROM omitted WHERE kind IN ('music','audiobooks') AND item=p.chapter);
    ")?;
    Ok(())
}

const FILES: &str = "
SELECT 'books' AS kind,b.id,b.title,b.format,
    coalesce(json_extract(b.fields,'$.author'),'') AS subtitle,
    NULL AS parent,b.pages AS amount,
    CAST(json_extract(b.fields,'$.series') AS TEXT) AS work, NULL AS collection,
    json_extract(b.fields,'$.seriesIndex') AS part,0 AS number,0 AS ordinal
FROM catalog b WHERE EXISTS(SELECT 1 FROM book_access a WHERE a.book=b.id AND a.owner IN(0,?1))
UNION ALL
SELECT 'videos',v.id,v.title,v.mime,coalesce(v.series,''),NULL,v.size,
    coalesce(v.series,v.group_title),coalesce(v.series_key,v.group_id),
    coalesce(v.season,0),coalesce(v.episode,v.position,0),0
FROM video_editions v WHERE EXISTS(SELECT 1 FROM video_files f WHERE f.video=v.id)
UNION ALL
SELECT CASE WHEN c.is_music THEN 'music' ELSE 'audiobooks' END,c.id,c.title,c.mime,
    CASE WHEN c.artist='' THEN c.album ELSE c.artist||' · '||c.album END,c.book,f.size,
    c.album,c.book,c.disc,c.track,c.ordinal
FROM audio_display c JOIN audio_chapters f ON f.id=c.id WHERE c.available";

pub(crate) fn settings(db: &Connection, uid: i64) -> Result<(String, String)> {
    Ok(db
        .query_row(
            "SELECT revision,layout FROM organizer_settings WHERE owner=?",
            [uid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or_else(|| (String::new(), "grid".into())))
}

// Clients prior to the page protocol expect the whole catalog including
// hidden rows. A numbered request only includes files in the current view.
const PAGE_SIZE: usize = 48;

#[derive(Default, Deserialize, serde::Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct View {
    page: Option<u32>,
    space: String,
    group: Option<i64>,
    kind: String,
    q: String,
    order: String,
    positions: bool,
    // Only the dedicated group picker can set an exclusion scope.
    #[serde(skip)]
    intake: Option<i64>,
}

impl View {
    fn validate(&self) -> Result<()> {
        if !matches!(
            self.space.as_str(),
            "" | "all" | "hidden" | "tag" | "folder"
        ) || !matches!(
            self.kind.as_str(),
            "" | "books" | "comics" | "music" | "videos" | "audiobooks"
        ) || !matches!(self.order.as_str(), "" | "series" | "title" | "reverse")
            || self.q.chars().count() > 200
            || self.group.is_some() && !matches!(self.space.as_str(), "tag" | "folder")
            || self.page.is_none()
                && (self.positions
                    || !self.space.is_empty()
                    || !self.kind.is_empty()
                    || !self.q.is_empty()
                    || !self.order.is_empty())
        {
            return Err(Error::bad("请检查文件筛选条件。"));
        }
        Ok(())
    }
}

fn group_index(db: &Connection, uid: i64, groups: &mut [Value]) -> Result<()> {
    // Count only items the current user can still browse. A missing original
    // retains its memberships but must not inflate any folder counts.
    if groups.is_empty() {
        return Ok(());
    }
    let mut q=db.prepare(
        "SELECT m.group_id,count(*) FROM organizer_members m
         WHERE m.owner=?1 AND NOT EXISTS (
            SELECT 1 FROM organizer_omitted o
            WHERE o.owner=m.owner AND o.kind=m.kind AND o.item=m.item)
         AND CASE m.kind
          WHEN 'books' THEN EXISTS(SELECT 1 FROM book_access b WHERE b.book=m.item AND b.owner IN (0,?1))
          WHEN 'videos' THEN EXISTS(SELECT 1 FROM video_files v WHERE v.video=m.item)
          ELSE EXISTS(SELECT 1 FROM audio_chapters c WHERE c.id=m.item AND c.available AND c.is_music=(m.kind='music'))
         END GROUP BY m.group_id")?;
    let counts = q
        .query_map([uid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<rusqlite::Result<std::collections::HashMap<_, _>>>()?;
    for g in groups {
        g["count"] = json!(
            g["id"]
                .as_i64()
                .and_then(|id| counts.get(&id))
                .copied()
                .unwrap_or(0)
        );
    }
    Ok(())
}

struct Window {
    files: Vec<Value>,
    total: usize,
    individually_hidden: usize,
    playable: usize,
    readable: usize,
    snapshot: String,
}

fn prepare_view(db: &Connection, uid: i64, view: &View) -> Result<()> {
    db.create_collation("file_number", crate::comic::natural)?;
    db.execute_batch(
        "CREATE TEMP TABLE organizer_issues (
        book TEXT PRIMARY KEY, title TEXT, collection INTEGER, ordinal INTEGER
    ) WITHOUT ROWID",
    )?;
    if matches!(view.kind.as_str(), "" | "books" | "comics") {
        crate::comic_series::index_for_organizer(db, uid)?;
    }
    Ok(())
}

type OnMatch<'a> = dyn FnMut(Item, usize, &rusqlite::Row<'_>) -> rusqlite::Result<()> + 'a;

// Resolve only the visible page after filtering. Progress changes while listening
// and must not invalidate a cross-page selection or affect its membership.
fn resume_point(db: &Connection, uid: i64, kind: &str, id: &str) -> Result<Option<Value>> {
    if kind == "books" {
        let mut query = db.prepare_cached(
            "SELECT coalesce((SELECT j.key FROM epub_layouts e, json_each(e.page_order) j
                WHERE e.book=p.book AND j.value=p.page),p.page)
             FROM progress p WHERE p.user_id=?1 AND p.book=?2 AND p.revision>0",
        )?;
        return Ok(query
            .query_row(params![uid, id], |row| {
                Ok(json!({"displayPage":row.get::<_, u32>(0)?}))
            })
            .optional()?);
    }
    // Audio progress belongs to an album. Show it on the saved chapter only.
    let mut query = db.prepare_cached(if kind == "videos" {
        "SELECT position_ms,duration_ms FROM video_progress
         WHERE user_id=?1 AND video=?2 AND revision>0"
    } else {
        "SELECT p.position_ms,p.duration_ms FROM audio_chapters c
         JOIN audio_progress p ON p.book=c.book AND p.chapter=c.id
         WHERE p.user_id=?1 AND c.id=?2 AND p.revision>0"
    })?;
    Ok(query
        .query_row(params![uid, id], |row| {
            Ok(json!({"positionMs":row.get::<_, i64>(0)?, "durationMs":row.get::<_, i64>(1)?}))
        })
        .optional()?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Positions {
    owner: String,
    revision: String,
    hidden: bool,
    items: Vec<Item>,
}

// A foreground check must not sort the library, fetch covers or touch the
// selection. Resolve one page in a single read transaction, in request order.
// Reject the entire check if any file left this member's visible/hidden space.
pub async fn positions(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(request): Json<Positions>,
) -> Result<Json<Vec<Option<Value>>>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            if preference_owner(&tx, uid)? != request.owner
                || settings(&tx, uid)?.0 != request.revision
            {
                return Err(Error::conflict("账号或分组已变化，请刷新。"));
            }
            let mut seen = std::collections::HashSet::new();
            if request.items.is_empty()
                || request.items.len() > PAGE_SIZE
                || request.items.iter().any(|item| !seen.insert(item))
            {
                return Err(Error::bad("请提供一页不重复的文件。"));
            }
            let mut hidden =
                tx.prepare("SELECT 1 FROM organizer_omitted WHERE owner=? AND kind=? AND item=?")?;
            let mut points = Vec::with_capacity(request.items.len());
            for item in &request.items {
                if !can_organize(&tx, uid, item)?
                    || hidden.exists(params![uid, item.kind, item.id])? != request.hidden
                {
                    return Err(Error::conflict("文件范围已变化，请刷新。"));
                }
                points.push(resume_point(&tx, uid, &item.kind, &item.id)?);
            }
            Ok(Json(points))
        })
        .await
}

fn page_rows(
    db: &Connection,
    uid: i64,
    view: &View,
    page: usize,
    mut selection: Option<&mut OnMatch<'_>>,
) -> Result<Window> {
    let text = view.q.trim().to_lowercase();
    // Only fixed fragments enter the query. Existing clients keep their title order.
    let order = match view.order.as_str() {
        "series" => {
            "COALESCE(i.title,NULLIF(f.work,''),f.title) COLLATE file_number,
            f.kind, i.collection, f.collection, COALESCE(i.ordinal,f.part),f.number,f.ordinal,
            f.title COLLATE file_number,f.id"
        }
        "title" => "f.title COLLATE file_number,f.kind,f.id",
        "reverse" => "f.title COLLATE file_number DESC,f.kind,f.id",
        _ => "f.title COLLATE NOCASE,f.kind,f.id",
    };
    let mut query = db.prepare(&format!(
        "{CATALOG}, files AS ({FILES})
         SELECT f.kind,f.id,f.title,f.format,f.subtitle,f.parent,f.amount,h.item IS NOT NULL,
           (SELECT json_group_array(group_id) FROM organizer_members m
            WHERE m.owner=?1 AND m.kind=f.kind AND m.item=f.id),
           CASE WHEN ?6 THEN (SELECT group_concat(g.name,' ') FROM organizer_members m
            JOIN organizer_groups g ON g.owner=m.owner AND g.id=m.group_id
            WHERE m.owner=?1 AND m.kind=f.kind AND m.item=f.id) END,i.title,f.work,
           CASE WHEN ?3 IS NOT NULL AND f.kind='books' THEN
             (SELECT position FROM personal_issues WHERE owner=?1 AND group_id=?3 AND item=f.id) END
         FROM files f LEFT JOIN organizer_hidden h ON h.owner=?1 AND h.kind=f.kind AND h.item=f.id
         LEFT JOIN organizer_issues i ON f.kind='books' AND i.book=f.id
         WHERE (?2='' OR f.kind=?2)
           AND (?3 IS NULL OR EXISTS (SELECT 1 FROM organizer_members m
              WHERE m.owner=?1 AND m.group_id=?3 AND m.kind=f.kind AND m.item=f.id))
           AND (?7 IS NULL OR NOT EXISTS (SELECT 1 FROM organizer_members m
              WHERE m.owner=?1 AND m.group_id=?7 AND m.kind=f.kind AND m.item=f.id))
           AND (NOT ?8 OR (f.kind='books' AND f.format IN ('pdf','cbz','comic-dir')
              AND EXISTS (SELECT 1 FROM shared_locations l WHERE l.book=f.id)
              AND NOT EXISTS (SELECT 1 FROM personal_issues p WHERE p.owner=?1 AND p.item=f.id)))
           AND (?4 OR ?5=EXISTS (SELECT 1 FROM organizer_omitted o
              WHERE o.owner=?1 AND o.kind=f.kind AND o.item=f.id))
         ORDER BY {order}"
    ))?;
    let family = if view.kind == "comics" {
        "books"
    } else {
        &view.kind
    };
    let mut rows = query.query(params![
        uid,
        family,
        view.group,
        view.page.is_none(),
        view.space == "hidden",
        !text.is_empty(),
        view.intake,
        match view.intake {
            Some(id) => comics::active(db, uid, id)?,
            None => false,
        }
    ])?;
    let mut files = Vec::new();
    let mut total = 0;
    let mut individually_hidden = 0;
    let mut playable = 0;
    let mut readable = 0;
    // A page-independent snapshot detects changes from scanning or rescanning
    // even when the count and the account's organizer revision did not change.
    let mut digest = Sha256::new();
    digest.update(uid.to_le_bytes());
    for s in [&view.space, &view.kind, &view.order, &text] {
        digest.update((s.len() as u64).to_le_bytes());
        digest.update(s.as_bytes());
    }
    digest.update(view.group.unwrap_or_default().to_le_bytes());
    if let Some(group) = view.intake {
        digest.update(b"intake");
        digest.update(group.to_le_bytes());
    }
    while let Some(r) = rows.next()? {
        let kind: String = r.get(0)?;
        let id: String = r.get(1)?;
        let comic: Option<String> = r.get(10)?;
        let format: String = r.get(3)?;
        if kind == "books" && !view.kind.is_empty() {
            let image = comic.is_some() || matches!(format.as_str(), "cbz" | "comic-dir");
            if image != (view.kind == "comics") {
                continue;
            }
        }
        if !text.is_empty() {
            let fields = [
                r.get::<_, String>(2)?,
                comic.clone().unwrap_or_default(),
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(9)?.unwrap_or_default(),
                r.get::<_, Option<String>>(11)?.unwrap_or_default(),
            ];
            if !fields.join(" ").to_lowercase().contains(&text) {
                continue;
            }
        }
        total += 1;
        let hidden: bool = r.get(7)?;
        individually_hidden += usize::from(hidden);
        for key in [&kind, &id] {
            digest.update((key.len() as u64).to_le_bytes());
            digest.update(key.as_bytes());
        }
        if matches!(kind.as_str(), "music" | "videos" | "audiobooks") {
            playable += 1;
        } else if kind == "books" {
            readable += 1;
        }
        if let Some(visit) = &mut selection {
            visit(Item { kind, id }, total - 1, r)?;
            continue;
        }
        if view.page.is_some() && (total - 1) / PAGE_SIZE != page {
            continue;
        }
        let memberships: Vec<i64> = crate::metadata::decode(r.get(8)?)?;
        let mut file = json!({
            "kind":kind, "id":id, "comic":comic, "format":format,
            "title": r.get::<_, String>(2)?,
            "subtitle": r.get::<_, String>(4)?,
            "parent": r.get::<_, Option<String>>(5)?,
            "amount": r.get::<_, i64>(6)?,
            "hidden": hidden,
            "groups": memberships
        });
        if !view.order.is_empty() {
            file["work"] = json!(r.get::<_, Option<String>>(11)?);
        }
        if let Some(number) = r.get::<_, Option<u32>>(12)? {
            file["issue"] = json!(number);
        }
        if view.positions
            && let Some(point) = resume_point(db, uid, &kind, &id)?
        {
            file["resume"] = point;
        }
        files.push(file);
    }
    Ok(Window {
        files,
        total,
        individually_hidden,
        playable,
        readable,
        snapshot: hex::encode(digest.finalize()),
    })
}

fn snapshot(db: &Connection, uid: i64, view: &View) -> Result<Json<Value>> {
    let (revision, layout) = settings(db, uid)?;
    let mut groups = db.prepare(
        "SELECT g.id,g.name,g.category,g.hidden,CASE WHEN c.group_id IS NOT NULL THEN
           (SELECT count(*) FROM personal_issues i WHERE i.owner=c.owner AND i.group_id=c.group_id) END
         FROM organizer_groups g LEFT JOIN personal_comics c ON c.owner=g.owner AND c.group_id=g.id
         WHERE g.owner=? ORDER BY g.name COLLATE NOCASE,g.id",
    )?;
    let mut groups = groups
        .query_map([uid], |r| {
            let mut group = json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "category": r.get::<_, String>(2)?,
                "hidden": r.get::<_, bool>(3)?
            });
            if let Some(total) = r.get::<_, Option<u32>>(4)? {
                group["issues"] = json!(total);
            }
            Ok(group)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut page = view.page.unwrap_or(0) as usize;
    let index = matches!(view.space.as_str(), "tag" | "folder")
        && !groups
            .iter()
            .any(|g| g["id"].as_i64() == view.group && g["category"] == view.space);
    let mut window = if index {
        group_index(db, uid, &mut groups)?;
        Window {
            files: vec![],
            total: 0,
            individually_hidden: 0,
            playable: 0,
            readable: 0,
            snapshot: String::new(),
        }
    } else {
        page_rows(db, uid, view, page, None)?
    };
    // The last page can disappear after a hide or a concurrent rescan.
    let total = window.total;
    let last = total.saturating_sub(1) / PAGE_SIZE;
    if page > last {
        page = last;
        if total > 0 {
            window = page_rows(db, uid, view, page, None)?;
        }
    }
    let mut response = json!({"owner":preference_owner(db,uid)?,"revision":revision,"layout":layout,"groups":groups,"files":window.files});
    if view.page.is_some() {
        if !index && !view.order.is_empty() {
            response["snapshot"] = json!(window.snapshot);
            response["playable"] = json!(window.playable);
            response["readable"] = json!(window.readable);
            response["individualHidden"] = json!(window.individually_hidden);
        }
        response["readingRun"] = playback::reading::state(db, uid)?;
        response["readingLists"] = json!(true);
        response["readingListEditing"] = json!(true);
        response["manualComics"] = json!(true);
        response["groupDownloads"] = json!(true);
        response["groupIntake"] = json!(true);
        response["groupEditLimit"] = json!(GROUP_EDIT_LIMIT);
        response["page"] = json!(page);
        response["total"] = json!(total);
        response["pageSize"] = json!(PAGE_SIZE);
    }
    Ok(Json(response))
}

pub async fn get(
    State(store): State<Store>,
    h: HeaderMap,
    Query(view): Query<View>,
) -> Result<Json<Value>> {
    view.validate()?;
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            prepare_view(&tx, uid, &view)?;
            snapshot(&tx, uid, &view)
        })
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReturnPoint {
    owner: String,
    view: View,
    anchor: Option<Item>,
}

// A saved page number can refer to different files after a rescan, reorder or
// another device's edit. Locate the old ID in the *current* filtered order.
// The lookup and page read share one transaction and all visibility rules.
pub async fn restore(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(request): Json<ReturnPoint>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let mut view = request.view;
    view.validate()?;
    if view.page.is_none()
        || view.order.is_empty()
        || !matches!(view.space.as_str(), "all" | "tag" | "folder")
    {
        return Err(Error::bad("无法恢复这个文件页面。"));
    }
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            if preference_owner(&tx, uid)? != request.owner {
                return Err(Error::conflict("账号已变化，请重新打开我的文件。"));
            }
            prepare_view(&tx, uid, &view)?;
            if let Some(anchor) = request.anchor
                && (view.space == "all" || view.group.is_some())
            {
                let mut found = None;
                page_rows(
                    &tx,
                    uid,
                    &view,
                    0,
                    Some(&mut |item, index, _| {
                        if item == anchor {
                            found = Some((index / PAGE_SIZE) as u32);
                        }
                        Ok(())
                    }),
                )?;
                if found.is_some() {
                    view.page = found;
                }
            }
            snapshot(&tx, uid, &view)
        })
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mutation {
    owner: String,
    revision: String,
    change: Change,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Change {
    ComicFolder {
        group: i64,
        enabled: bool,
    },
    MoveIssue {
        group: i64,
        item: String,
        position: u32,
    },
    Layout {
        layout: String,
    },
    Create {
        category: String,
        name: String,
        files: Option<Targets>,
    },
    Rename {
        group: i64,
        name: String,
    },
    Remove {
        group: i64,
    },
    HideTag {
        group: i64,
        hidden: bool,
    },
    Intake {
        group: i64,
        filter: intake::Filter,
        files: Targets,
    },
    Organize {
        groups: Vec<GroupEdit>,
        files: Targets,
    },
    Membership {
        group: i64,
        add: bool,
        files: Targets,
    },
    Hide {
        hidden: bool,
        files: Targets,
    },
}
const GROUP_EDIT_LIMIT: usize = 32;

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum GroupEdit {
    Existing { group: i64, add: bool },
    New { category: String, name: String },
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Targets {
    Items(Vec<Item>),
    Results { snapshot: String, except: Vec<Item> },
}

impl Targets {
    fn resolve(self, db: &Connection, uid: i64, view: &View) -> Result<Vec<Item>> {
        match self {
            Self::Items(files) => {
                if files.is_empty() || files.len() > 200 {
                    return Err(Error::bad("逐项勾选一次可整理 1 到 200 个文件。"));
                }
                Ok(files)
            }
            Self::Results { snapshot, except } => {
                if view.page.is_none() || view.order.is_empty() || except.len() > 200 {
                    return Err(Error::bad("请重新选择当前范围内的文件。"));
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
                let mut files = Vec::new();
                let current = page_rows(
                    db,
                    uid,
                    view,
                    0,
                    Some(&mut |item, _, _| {
                        files.push(item);
                        Ok(())
                    }),
                )?;
                if current.snapshot != snapshot {
                    return Err(Error::conflict(
                        "筛选结果已变化，本次未保存。请刷新后重新选择。",
                    ));
                }
                let count = except.len();
                let mut omitted: std::collections::HashSet<_> = except.into_iter().collect();
                if count != omitted.len() {
                    return Err(Error::bad("请勿重复排除同一文件。"));
                }
                files.retain(|f| !omitted.remove(f));
                if files.is_empty() || !omitted.is_empty() {
                    return Err(Error::bad("选择为空或包含范围外的文件，请重新选择。"));
                }
                Ok(files)
            }
        }
    }
}

#[derive(Deserialize, serde::Serialize, Eq, PartialEq, Hash)]
#[serde(deny_unknown_fields)]
struct Item {
    kind: String,
    id: String,
}

fn check_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 60 || name.chars().any(char::is_control) {
        return Err(Error::bad("名称需为 1 到 60 个字符，不能有控制字符。"));
    }
    Ok(name)
}

fn group_type(db: &Connection, uid: i64, id: i64) -> Result<String> {
    db.query_row(
        "SELECT category FROM organizer_groups WHERE owner=? AND id=?",
        params![uid, id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| Error::bad("找不到该分组。"))
}

fn can_organize(db: &Connection, uid: i64, f: &Item) -> Result<bool> {
    let sql = match f.kind.as_str() {
        "books" => "SELECT 1 FROM book_access WHERE owner IN (0,?1) AND book=?2",
        "videos" => "SELECT 1 FROM video_files WHERE video=?1",
        "music" | "audiobooks" => {
            "SELECT 1 FROM audio_chapters WHERE id=?1 AND available AND is_music=?2"
        }
        _ => return Err(Error::bad("文件类型无效。")),
    };
    let mut query = db.prepare_cached(sql)?;
    let found = match f.kind.as_str() {
        "books" => query.exists(params![uid, f.id])?,
        "videos" => query.exists([&f.id])?,
        _ => query.exists(params![f.id, f.kind == "music"])?,
    };
    Ok(found)
}

fn edit_files(
    db: &Connection,
    uid: i64,
    group: Option<i64>,
    add: bool,
    files: &[Item],
) -> Result<()> {
    if let Some(id) = group {
        group_type(db, uid, id)?;
    }
    validate_files(db, uid, files)?;
    write_files(db, uid, group, add, files)
}

fn validate_files(db: &Connection, uid: i64, files: &[Item]) -> Result<()> {
    for f in files {
        if !can_organize(db, uid, f)? {
            return Err(Error::bad("文件已不可用，请刷新列表。"));
        }
    }
    Ok(())
}

fn write_files(
    db: &Connection,
    uid: i64,
    group: Option<i64>,
    add: bool,
    files: &[Item],
) -> Result<()> {
    let mut update = db.prepare(match (group, add) {
        (Some(_), true) => {
            "INSERT OR IGNORE INTO organizer_members(owner,kind,item,group_id) VALUES(?1,?2,?3,?4)"
        }
        (Some(_), false) => {
            "DELETE FROM organizer_members WHERE owner=?1 AND kind=?2 AND item=?3 AND group_id=?4"
        }
        (None, true) => "INSERT OR IGNORE INTO organizer_hidden VALUES(?1,?2,?3)",
        (None, false) => "DELETE FROM organizer_hidden WHERE owner=?1 AND kind=?2 AND item=?3",
    })?;
    for f in files {
        if let Some(id) = group {
            update.execute(params![uid, f.kind, f.id, id])?;
        } else {
            update.execute(params![uid, f.kind, f.id])?;
        }
    }
    if let Some(id) = group
        && comics::active(db, uid, id)?
    {
        if add {
            comics::append(db, uid, id, files)?;
        } else {
            comics::order(db, uid, id, None)?;
        }
    }
    Ok(())
}

fn create_group(db: &Connection, uid: i64, category: &str, name: &str) -> Result<i64> {
    if !matches!(category, "tag" | "folder") {
        return Err(Error::bad("请选择标签或虚拟文件夹。"));
    }
    if db.execute(
        "INSERT OR IGNORE INTO organizer_groups(owner,category,name) VALUES(?,?,?)",
        params![uid, category, check_name(name)?],
    )? == 0
    {
        return Err(Error::conflict("已存在同名分组。"));
    }
    Ok(db.last_insert_rowid())
}

// Resolve the original selection exactly once. Moving out of a folder or
// joining a hidden tag can change the view that supplied the selection.
fn organize(
    db: &Connection,
    uid: i64,
    view: &View,
    groups: Vec<GroupEdit>,
    files: Targets,
) -> Result<()> {
    if groups.is_empty() || groups.len() > GROUP_EDIT_LIMIT {
        return Err(Error::bad("请选择 1 到 32 个分组。"));
    }
    let mut ids = std::collections::HashSet::new();
    for edit in &groups {
        if let GroupEdit::Existing { group, .. } = edit {
            if !ids.insert(*group) {
                return Err(Error::bad("同一分组只能选择一次。"));
            }
            group_type(db, uid, *group)?;
        }
    }
    let files = files.resolve(db, uid, view)?;
    validate_files(db, uid, &files)?;
    // Remove first so a manual comic issue can move to a new series.
    // A failure at any step rolls back all edits, including new groups.
    for edit in &groups {
        if let GroupEdit::Existing { group, add: false } = edit {
            write_files(db, uid, Some(*group), false, &files)?;
        }
    }
    for edit in groups {
        let id = match edit {
            GroupEdit::Existing { group, add: true } => group,
            GroupEdit::Existing { add: false, .. } => continue,
            GroupEdit::New { category, name } => create_group(db, uid, &category, &name)?,
        };
        write_files(db, uid, Some(id), true, &files)?;
    }
    Ok(())
}

fn apply(db: &Connection, uid: i64, view: &View, change: Change) -> Result<()> {
    match change {
        Change::ComicFolder { group, enabled } => comics::set(db, uid, group, enabled)?,
        Change::MoveIssue {
            group,
            item,
            position,
        } => comics::order(db, uid, group, Some((item, position)))?,
        Change::Layout { layout } => {
            if !matches!(layout.as_str(), "grid" | "list" | "details") {
                return Err(Error::bad("请重新选择视图。"));
            }
            db.execute(
                "UPDATE organizer_settings SET layout=? WHERE owner=?",
                params![layout, uid],
            )?;
        }
        Change::Create {
            category,
            name,
            files,
        } => {
            let group = create_group(db, uid, &category, &name)?;
            if let Some(files) = files {
                edit_files(db, uid, Some(group), true, &files.resolve(db, uid, view)?)?;
            }
        }
        Change::Rename { group, name } => {
            group_type(db, uid, group)?;
            if comics::active(db, uid, group)? {
                comics::validate_title(&name)?;
            }
            if db.execute(
                "UPDATE OR IGNORE organizer_groups SET name=? WHERE owner=? AND id=?",
                params![check_name(&name)?, uid, group],
            )? == 0
            {
                return Err(Error::conflict("已存在同名分组。"));
            }
        }
        Change::Remove { group } => {
            group_type(db, uid, group)?;
            db.execute(
                "DELETE FROM organizer_groups WHERE owner=? AND id=?",
                params![uid, group],
            )?;
        }
        Change::HideTag { group, hidden } => {
            if group_type(db, uid, group)? != "tag" {
                return Err(Error::bad("请选择标签。"));
            }
            db.execute(
                "UPDATE organizer_groups SET hidden=? WHERE owner=? AND id=?",
                params![hidden, uid, group],
            )?;
        }
        Change::Intake {
            group,
            filter,
            files,
        } => intake::add(db, uid, group, filter, files)?,
        Change::Organize { groups, files } => organize(db, uid, view, groups, files)?,
        Change::Membership { group, add, files } => {
            edit_files(db, uid, Some(group), add, &files.resolve(db, uid, view)?)?
        }
        Change::Hide { hidden, files } => {
            edit_files(db, uid, None, hidden, &files.resolve(db, uid, view)?)?
        }
    }
    Ok(())
}

// Both online edits and queued device changes compare and rotate this
// revision inside the same immediate transaction as the actual writes.
fn begin_edit(db: &Connection, uid: i64, owner: &str, revision: &str) -> Result<()> {
    if preference_owner(db, uid)? != owner {
        return Err(Error::conflict("家庭库或账号已切换，请重新登录。"));
    }
    if settings(db, uid)?.0 != revision {
        return Err(Error::conflict("其他页面已修改整理设置，请刷新后重试。"));
    }
    db.execute(
        "INSERT INTO organizer_settings(owner,revision) VALUES(?,lower(hex(randomblob(16))))
         ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision",
        [uid],
    )?;
    Ok(())
}

pub async fn save(
    State(store): State<Store>,
    h: HeaderMap,
    Query(view): Query<View>,
    Json(input): Json<Mutation>,
) -> Result<Json<Value>> {
    view.validate()?;
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            begin_edit(&tx, uid, &input.owner, &input.revision)?;
            // Candidates can include comics even when the destination view
            // currently shows only audio or video.
            if matches!(input.change, Change::Intake { .. }) {
                prepare_view(&tx, uid, &View::default())?;
            } else {
                prepare_view(&tx, uid, &view)?;
            }
            let refresh = match &input.change {
                Change::ComicFolder { .. } | Change::MoveIssue { .. } => true,
                Change::Organize { groups, .. } => {
                    let mut affected = false;
                    for edit in groups {
                        if let GroupEdit::Existing { group, .. } = edit
                            && comics::active(&tx, uid, *group)?
                        {
                            affected = true;
                            break;
                        }
                    }
                    affected
                }
                Change::Intake { group, .. }
                | Change::Membership { group, .. }
                | Change::Remove { group }
                | Change::Rename { group, .. } => comics::active(&tx, uid, *group)?,
                _ => false,
            };
            apply(&tx, uid, &view, input.change)?;
            if refresh && matches!(view.kind.as_str(), "" | "books" | "comics") {
                tx.execute("DELETE FROM temp.organizer_issues", [])?;
                crate::comic_series::index_for_organizer(&tx, uid)?;
            }
            let result = snapshot(&tx, uid, &view)?;
            tx.commit()?;
            Ok(result)
        })
        .await
}
