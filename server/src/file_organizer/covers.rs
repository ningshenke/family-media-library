//! A group presents one currently visible membership. Never return the
//! identity or title of a suspended choice, not even in a fallback label.
use super::{Item, copies, group_type};
use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
};
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Mode {
    Auto,
    Icon,
    Pick,
}

const VISIBLE: &str = "
    NOT EXISTS(SELECT 1 FROM organizer_omitted o
        WHERE o.owner=m.owner AND o.kind=m.kind AND o.item=m.item)
    AND NOT EXISTS(SELECT 1 FROM archived_media a WHERE a.kind=m.kind AND a.item=m.item)
    AND CASE m.kind
        WHEN 'books' THEN EXISTS(SELECT 1 FROM book_access b WHERE b.book=m.item AND b.owner IN (0,?1))
        WHEN 'videos' THEN EXISTS(SELECT 1 FROM video_files f WHERE f.video=m.item)
        ELSE EXISTS(SELECT 1 FROM audio_chapters c
            WHERE c.id=m.item AND c.available AND c.is_music=(m.kind='music'))
    END";

pub(super) fn set(
    db: &Connection,
    uid: i64,
    group: i64,
    mode: Mode,
    file: Option<Item>,
) -> Result<()> {
    group_type(db, uid, group)?;
    let choice = match (mode, file) {
        (Mode::Auto, None) => {
            db.execute(
                "DELETE FROM organizer_covers WHERE owner=? AND group_id=?",
                [uid, group],
            )?;
            return Ok(());
        }
        (Mode::Icon, None) => None,
        (Mode::Pick, Some(f)) => {
            let sql = format!(
                "SELECT 1 FROM organizer_members m
                WHERE m.owner=?1 AND group_id=?2 AND m.kind=?3 AND m.item=?4 AND {VISIBLE}"
            );
            if !db
                .prepare(&sql)?
                .exists(params![uid, group, f.kind, f.id])?
            {
                return Err(Error::conflict("请选择本组内仍然可见的文件。"));
            }
            Some(f)
        }
        _ => return Err(Error::bad("请检查分组封面选项。")),
    };
    db.execute(
        "INSERT INTO organizer_covers(owner,group_id,kind,item) VALUES(?,?,?,?)
        ON CONFLICT(owner,group_id) DO UPDATE SET kind=excluded.kind,item=excluded.item",
        params![
            uid,
            group,
            choice.as_ref().map(|f| &f.kind),
            choice.as_ref().map(|f| &f.id)
        ],
    )?;
    Ok(())
}

struct Preview {
    count: i64,
    mode: &'static str,
    file: Option<Item>,
}

impl Preview {
    fn stamp(uid: i64, group: i64, f: &Item) -> String {
        digest(format!("{uid}/{group}/{}/{}", f.kind, f.id).as_bytes())
    }
}

// Rank only accessible candidates. The same rows drive the count and
// the cover. Prefer manual issue order and known artwork to a plain TXT.
// Restrict image requests to one group even in a large personal library.
fn previews(db: &Connection, uid: i64, only: Option<i64>) -> Result<HashMap<i64, Preview>> {
    let scope = if only.is_some() {
        "AND m.group_id=?2"
    } else {
        ""
    };
    let sql=format!("WITH visible AS (
        SELECT m.group_id,m.kind,m.item,count(*) OVER(PARTITION BY m.group_id) AS total,
            row_number() OVER(PARTITION BY m.group_id ORDER BY
            CASE WHEN m.kind=p.kind AND m.item=p.item THEN 0
                WHEN i.position IS NOT NULL THEN 1
                WHEN b.format IN ('cbz','comic-dir','epub','kindle') OR EXISTS (
                    SELECT 1 FROM book_cover_choices c WHERE c.book=b.id AND c.scope=0 AND c.image IS NOT NULL) THEN 2
                WHEN m.kind='videos' THEN 3 WHEN m.kind<>'books' THEN 4 ELSE 5 END,
            i.position,m.kind,m.item) AS rank
        FROM organizer_members m
        LEFT JOIN organizer_covers p ON p.owner=m.owner AND p.group_id=m.group_id
        LEFT JOIN personal_issues i ON m.kind='books' AND i.owner=m.owner AND i.group_id=m.group_id AND i.item=m.item
        LEFT JOIN books b ON m.kind='books' AND b.id=m.item
        WHERE m.owner=?1 {scope} AND {VISIBLE})
        SELECT g.id,coalesce(v.total,0),v.kind,v.item,
            CASE WHEN p.group_id IS NULL THEN 'auto' WHEN p.item IS NULL THEN 'icon'
                 WHEN p.kind=v.kind AND p.item=v.item THEN 'pick' ELSE 'paused' END
        FROM organizer_groups g
        LEFT JOIN visible v ON v.group_id=g.id AND v.rank=1
        LEFT JOIN organizer_covers p ON p.group_id=g.id AND p.owner=g.owner
        WHERE g.owner=?1 AND (?2 IS NULL OR g.id=?2)");
    let mut stmt = db.prepare(&sql)?;
    let rows = stmt.query_map(params![uid, only], |r| {
        let mode = match r.get::<_, String>(4)?.as_str() {
            "paused" => "paused",
            "pick" => "pick",
            "icon" => "icon",
            _ => "auto",
        };
        let file = match r.get::<_, Option<String>>(2)? {
            Some(kind) if mode != "icon" => Some(Item {
                kind,
                id: r.get(3)?,
            }),
            _ => None,
        };
        Ok((
            r.get(0)?,
            Preview {
                count: r.get(1)?,
                mode,
                file,
            },
        ))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn directory(
    db: &Connection,
    uid: i64,
    groups: &mut [Value],
    only: Option<i64>,
) -> Result<Value> {
    let mut result = json!({});
    let mut previews = previews(db, uid, only)?;
    for g in groups {
        let group = g["id"].as_i64().expect("group ID");
        let Some(p) = previews.remove(&group) else {
            continue;
        };
        if only.is_none() {
            g["count"] = json!(p.count);
        }
        let mut info = json!({"mode":p.mode});
        if let Some(file) = p.file {
            info["member"] = json!({"kind":file.kind,"id":file.id,
                "title":copies::queue_title(db,&file)?,"stamp":Preview::stamp(uid,group,&file)});
        }
        result[group.to_string()] = info;
    }
    Ok(result)
}

async fn current(store: &Store, headers: &HeaderMap, group: i64, stamp: String) -> Result<Item> {
    let key = session(headers)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            previews(&tx, uid, Some(group))?
                .remove(&group)
                .and_then(|p| p.file)
                .filter(|f| Preview::stamp(uid, group, f) == stamp)
                .ok_or_else(|| Error(StatusCode::NOT_FOUND, "分组封面已变化。".into()))
        })
        .await
}

pub(crate) async fn image(
    State(store): State<Store>,
    Path((group, stamp)): Path<(i64, String)>,
    headers: HeaderMap,
) -> Result<Response> {
    let f = current(&store, &headers, group, stamp.clone()).await?;
    let state = State(store.clone());
    let id = Path(f.id);
    let mut response = match f.kind.as_str() {
        "books" => {
            crate::covers::get(state, id, Query(Default::default()), headers.clone()).await?
        }
        "videos" => {
            crate::video_poster::get(state, id, headers.clone(), Query(Default::default())).await?
        }
        // Never fall back to embedded artwork from another, possibly hidden chapter.
        _ => crate::media_art::track(state, id, headers.clone()).await?,
    };
    // Decoding and frame extraction can outlive a concurrent hide or move.
    current(&store, &headers, group, stamp).await?;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    Ok(response)
}
