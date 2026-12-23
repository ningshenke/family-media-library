//! Download selection refers to the signed-in member's visible catalog, never
//! to a path supplied by a client. Playback and download use the same order,
//! inclusion/exclusion semantics and page-independent snapshot.
use super::{
    Item,
    playback::{Scope, reading},
};
use crate::{
    auth::{preference_owner, session, user},
    db::{Result, Store},
};
use axum::{Json, extract::State, http::HeaderMap};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Component, Path};

#[derive(Deserialize)]
pub struct Request(Selection);

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Selection {
    Files {
        scope: Box<Scope>,
        offset: u32,
    },
    Reading {
        reading: reading::Download,
        offset: u32,
    },
}

// Only a planning hint. The ordinary per-file endpoints still check identity,
// access and content on transfer. Do not walk image directories on a preview.
fn file_size(root: &Path, relative: &str) -> Option<u64> {
    if !Path::new(relative)
        .components()
        .all(|c| matches!(c, Component::Normal(_)))
    {
        return None;
    }
    let file = root.join(relative).canonicalize().ok()?;
    if !file.starts_with(root) {
        return None;
    }
    let metadata = file.metadata().ok()?;
    metadata.is_file().then_some(metadata.len())
}

pub async fn preview(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(Request(req)): Json<Request>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let root = store.books.clone();
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            let mut locations =
                tx.prepare("SELECT path FROM locations WHERE book=? ORDER BY path")?;
            let mut items = Vec::new();
            let mut count = 0;
            let start = match &req {
                Selection::Files { offset, .. } | Selection::Reading { offset, .. } => {
                    *offset as usize
                }
            };
            let mut collect = |item: Item, _: usize, r: &rusqlite::Row<'_>| {
                count += 1;
                if count <= start || items.len() >= 512 {
                    return Ok(());
                }
                let title: String = r.get(2)?;
                let format: String = r.get(3)?;
                let amount: i64 = r.get(6)?;
                let mut entry =
                    json!({"kind":item.kind,"id":item.id,"title":title,"format":format});
                entry["groups"] = crate::metadata::decode(r.get::<_, String>(8)?)?;
                if item.kind == "books" {
                    let comic = r.get::<_, Option<String>>(10)?.is_some()
                        || matches!(format.as_str(), "comic-dir" | "cbz");
                    entry["comic"] = json!(comic);
                    entry["pages"] = json!(amount);
                    if format != "comic-dir" {
                        let mut paths = locations.query([&item.id])?;
                        while let Some(path) = paths.next()? {
                            if let Some(size) = file_size(&root, &path.get::<_, String>(0)?) {
                                entry["bytes"] = json!(size);
                                break;
                            }
                        }
                    }
                } else {
                    entry["bytes"] = json!(amount);
                }
                items.push(entry);
                Ok(())
            };
            let group = match req {
                Selection::Files { scope, .. } => {
                    scope.visit(&tx, uid, &mut collect)?;
                    None
                }
                Selection::Reading { reading, .. } => {
                    Some(reading.visit(&tx, uid, &mut collect)?)
                }
            };
            let end = start + items.len();
            let mut result = json!({"owner":preference_owner(&tx,uid)?,"items":items,"total":count,
                "next":(end<count).then_some(end)});
            if let Some(id) = group {
                result["readingGroup"] = json!(id);
            }
            Ok(Json(result))
        })
        .await
}
