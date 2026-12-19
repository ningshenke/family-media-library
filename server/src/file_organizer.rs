//! The file browser groups stable catalog items. It never changes a path,
//! modifies shared metadata or grants access to an original.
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
    NULL AS parent,b.pages AS amount
FROM catalog b WHERE EXISTS(SELECT 1 FROM book_access a WHERE a.book=b.id AND a.owner IN(0,?1))
UNION ALL
SELECT 'videos',v.id,v.title,v.mime,coalesce(v.series,''),NULL,v.size
FROM video_editions v WHERE EXISTS(SELECT 1 FROM video_files f WHERE f.video=v.id)
UNION ALL
SELECT CASE WHEN c.is_music THEN 'music' ELSE 'audiobooks' END,c.id,c.title,c.mime,
    CASE WHEN c.artist='' THEN c.album ELSE c.artist||' · '||c.album END,c.book,f.size
FROM audio_display c JOIN audio_chapters f ON f.id=c.id WHERE c.available";

fn settings(db: &Connection, uid: i64) -> Result<(String, String)> {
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

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct View {
    page: Option<u32>,
    space: String,
    group: Option<i64>,
    kind: String,
    q: String,
}

impl View {
    fn validate(&self) -> Result<()> {
        if !matches!(
            self.space.as_str(),
            "" | "all" | "hidden" | "tag" | "folder"
        ) || !matches!(
            self.kind.as_str(),
            "" | "books" | "comics" | "music" | "videos" | "audiobooks"
        ) || self.q.chars().count() > 200
            || self.group.is_some() && !matches!(self.space.as_str(), "tag" | "folder")
            || self.page.is_none()
                && (!self.space.is_empty() || !self.kind.is_empty() || !self.q.is_empty())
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

fn page_rows(db: &Connection, uid: i64, view: &View, page: usize) -> Result<(Vec<Value>, usize)> {
    let text = view.q.trim().to_lowercase();
    let mut query = db.prepare(&format!(
        "{CATALOG}, files AS ({FILES})
         SELECT f.*,h.item IS NOT NULL,
           (SELECT json_group_array(group_id) FROM organizer_members m
            WHERE m.owner=?1 AND m.kind=f.kind AND m.item=f.id),
           CASE WHEN ?6 THEN (SELECT group_concat(g.name,' ') FROM organizer_members m
            JOIN organizer_groups g ON g.owner=m.owner AND g.id=m.group_id
            WHERE m.owner=?1 AND m.kind=f.kind AND m.item=f.id) END
         FROM files f LEFT JOIN organizer_hidden h ON h.owner=?1 AND h.kind=f.kind AND h.item=f.id
         WHERE (?2='' OR f.kind=?2)
           AND (?3 IS NULL OR EXISTS (SELECT 1 FROM organizer_members m
              WHERE m.owner=?1 AND m.group_id=?3 AND m.kind=f.kind AND m.item=f.id))
           AND (?4 OR ?5=EXISTS (SELECT 1 FROM organizer_omitted o
              WHERE o.owner=?1 AND o.kind=f.kind AND o.item=f.id))
         ORDER BY f.title COLLATE NOCASE,f.kind,f.id"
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
        !text.is_empty()
    ])?;
    let issues = if family.is_empty() || family == "books" {
        crate::comic_series::issue_titles(db)?
    } else {
        Default::default()
    };
    let mut result = Vec::new();
    let mut total = 0;
    while let Some(r) = rows.next()? {
        let kind: String = r.get(0)?;
        let id: String = r.get(1)?;
        let comic = if kind == "books" {
            issues.get(&id)
        } else {
            None
        };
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
                comic.cloned().unwrap_or_default(),
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(9)?.unwrap_or_default(),
            ];
            if !fields.join(" ").to_lowercase().contains(&text) {
                continue;
            }
        }
        total += 1;
        if view.page.is_some() && (total - 1) / PAGE_SIZE != page {
            continue;
        }
        let memberships: Vec<i64> = crate::metadata::decode(r.get(8)?)?;
        result.push(json!({
            "kind":kind, "id":id, "comic":comic, "format":format,
            "title": r.get::<_, String>(2)?,
            "subtitle": r.get::<_, String>(4)?,
            "parent": r.get::<_, Option<String>>(5)?,
            "amount": r.get::<_, i64>(6)?,
            "hidden": r.get::<_, bool>(7)?,
            "groups": memberships
        }));
    }
    Ok((result, total))
}

fn snapshot(db: &Connection, uid: i64, view: &View) -> Result<Json<Value>> {
    let (revision, layout) = settings(db, uid)?;
    let mut groups = db.prepare(
        "SELECT id,name,category,hidden FROM organizer_groups
         WHERE owner=? ORDER BY name COLLATE NOCASE,id",
    )?;
    let mut groups = groups
        .query_map([uid], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "category": r.get::<_, String>(2)?,
                "hidden": r.get::<_, bool>(3)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut page = view.page.unwrap_or(0) as usize;
    let index = matches!(view.space.as_str(), "tag" | "folder")
        && !groups
            .iter()
            .any(|g| g["id"].as_i64() == view.group && g["category"] == view.space);
    let (mut files, total) = if index {
        group_index(db, uid, &mut groups)?;
        (Vec::new(), 0)
    } else {
        page_rows(db, uid, view, page)?
    };
    // The last page can disappear after a hide or a concurrent rescan.
    let last = total.saturating_sub(1) / PAGE_SIZE;
    if page > last {
        page = last;
        if total > 0 {
            files = page_rows(db, uid, view, page)?.0;
        }
    }
    let mut response = json!({"owner":preference_owner(db,uid)?,"revision":revision,"layout":layout,"groups":groups,"files":files});
    if view.page.is_some() {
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
    Layout {
        layout: String,
    },
    Create {
        category: String,
        name: String,
        files: Option<Vec<Item>>,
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
    Membership {
        group: i64,
        add: bool,
        files: Vec<Item>,
    },
    Hide {
        hidden: bool,
        files: Vec<Item>,
    },
}
#[derive(Deserialize)]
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

fn edit_files(
    db: &Connection,
    uid: i64,
    group: Option<i64>,
    add: bool,
    files: &[Item],
) -> Result<()> {
    if files.is_empty() || files.len() > 200 {
        return Err(Error::bad("一次可整理 1 到 200 个文件。"));
    }
    if let Some(id) = group {
        group_type(db, uid, id)?;
    }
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
        if !found {
            return Err(Error::bad("文件已不可用，请刷新列表。"));
        }
        if let Some(id) = group {
            update.execute(params![uid, f.kind, f.id, id])?;
        } else {
            update.execute(params![uid, f.kind, f.id])?;
        }
    }
    Ok(())
}

fn apply(db: &Connection, uid: i64, change: Change) -> Result<()> {
    match change {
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
            if !matches!(category.as_str(), "tag" | "folder") {
                return Err(Error::bad("请选择标签或虚拟文件夹。"));
            }
            if db.execute(
                "INSERT OR IGNORE INTO organizer_groups(owner,category,name) VALUES(?,?,?)",
                params![uid, category, check_name(&name)?],
            )? == 0
            {
                return Err(Error::conflict("已存在同名分组。"));
            }
            if let Some(files) = files {
                edit_files(db, uid, Some(db.last_insert_rowid()), true, &files)?;
            }
        }
        Change::Rename { group, name } => {
            group_type(db, uid, group)?;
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
        Change::Membership { group, add, files } => edit_files(db, uid, Some(group), add, &files)?,
        Change::Hide { hidden, files } => edit_files(db, uid, None, hidden, &files)?,
    }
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
    store.work(move|db|{
  let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
  let uid=user(&tx,&key)?.id;
  if preference_owner(&tx,uid)?!=input.owner{return Err(Error::conflict("家庭库或账号已切换，请重新登录。"))}
  if settings(&tx,uid)?.0!=input.revision{return Err(Error::conflict("其他页面已修改整理设置，请刷新后重试。"))}
  tx.execute("INSERT INTO organizer_settings(owner,revision) VALUES(?,lower(hex(randomblob(16))))
            ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision",[uid])?;
  apply(&tx,uid,input.change)?;
  let result=snapshot(&tx,uid,&view)?;
  tx.commit()?;
  Ok(result)
 }).await
}
