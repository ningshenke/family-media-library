//! The file browser groups stable catalog items. It never changes a path,
//! modifies shared metadata or grants access to an original.
use crate::{
    auth::{preference_owner, session, user},
    db::{Error, Result, Store},
    metadata::CATALOG,
};
use axum::{Json, extract::State, http::HeaderMap};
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

fn snapshot(db: &Connection, uid: i64) -> Result<Json<Value>> {
    let (revision, layout) = settings(db, uid)?;
    let mut groups = db.prepare(
        "SELECT id,name,category,hidden FROM organizer_groups
         WHERE owner=? ORDER BY name COLLATE NOCASE,id",
    )?;
    let groups = groups
        .query_map([uid], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "name": r.get::<_, String>(1)?,
                "category": r.get::<_, String>(2)?,
                "hidden": r.get::<_, bool>(3)?
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut q = db.prepare(&format!(
        "{CATALOG}, files AS ({FILES})
   SELECT f.*,h.item IS NOT NULL,(SELECT json_group_array(group_id) FROM organizer_members m
         WHERE m.owner=?1 AND m.kind=f.kind AND m.item=f.id)
   FROM files f LEFT JOIN organizer_hidden h ON h.owner=?1 AND h.kind=f.kind AND h.item=f.id
   ORDER BY f.title COLLATE NOCASE,f.kind,f.id"
    ))?;
    let issues = crate::comic_series::issue_titles(db)?;
    let files = q
        .query_map([uid], |r| {
            let kind: String = r.get(0)?;
            let id: String = r.get(1)?;
            let comic = if kind == "books" {
                issues.get(&id)
            } else {
                None
            };
            let memberships: Vec<i64> = crate::metadata::decode(r.get(8)?)?;
            Ok(json!({
                "kind": kind, "id": id, "comic": comic,
                "title": r.get::<_, String>(2)?,
                "format": r.get::<_, String>(3)?,
                "subtitle": r.get::<_, String>(4)?,
                "parent": r.get::<_, Option<String>>(5)?,
                "amount": r.get::<_, i64>(6)?,
                "hidden": r.get::<_, bool>(7)?,
                "groups": memberships
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Json(
        json!({"owner":preference_owner(db,uid)?,"revision":revision,"layout":layout,"groups":groups,"files":files}),
    ))
}

pub async fn get(State(store): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            snapshot(&tx, uid)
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
    Json(input): Json<Mutation>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move|db|{
  let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
  let uid=user(&tx,&key)?.id;
  if preference_owner(&tx,uid)?!=input.owner{return Err(Error::conflict("家庭库或账号已切换，请重新登录。"))}
  if settings(&tx,uid)?.0!=input.revision{return Err(Error::conflict("其他页面已修改整理设置，请刷新后重试。"))}
  tx.execute("INSERT INTO organizer_settings(owner,revision) VALUES(?,lower(hex(randomblob(16))))
            ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision",[uid])?;
  apply(&tx,uid,input.change)?;
  let result=snapshot(&tx,uid)?;
  tx.commit()?;
  Ok(result)
 }).await
}
