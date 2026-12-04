use super::{CATALOG, Record, normalized, patched, record, write_overrides};
use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

const PAGE: u32 = 32;
const MAX_BOOKS: usize = 100;

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Search {
    q: String,
    offset: u32,
}

pub async fn candidates(
    State(store): State<Store>,
    h: HeaderMap,
    Query(search): Query<Search>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move |db| search_catalog(db, &key, search)).await
}

fn search_catalog(db: &Connection, key: &str, search: Search) -> Result<Json<Value>> {
    let actor = user(db, key)?;
    actor.require_admin()?;
    if search.q.chars().count() > 256 {
        return Err(Error::bad("搜索词最多 256 个字"));
    }
    let mut q=db.prepare(&format!("{CATALOG}, shared AS (
                SELECT book,coalesce(min(CASE WHEN instr(lower(path),lower(?2))>0 THEN path END),min(path)) AS path
                FROM shared_locations GROUP BY book)
            SELECT b.id,b.title,b.format,coalesce(json_extract(b.fields,'$.author'),'') AS author,s.path
            FROM shared s JOIN catalog b ON b.id=s.book
            WHERE ?2='' OR instr(lower(b.title||' '||author||' '||coalesce(json_extract(b.fields,'$.series'),'')||' '||
                coalesce((SELECT group_concat(value,' ') FROM json_each(b.fields,'$.tags')),'')||' '||s.path), lower(?2))>0
            ORDER BY b.title COLLATE NOCASE,b.id LIMIT ?3 OFFSET ?4"))?;
    let mut items=q.query_map(params![actor.id,search.q.trim(),PAGE+1,search.offset],|r|Ok(json!({
            "id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"format":r.get::<_,String>(2)?,
            "author":r.get::<_,String>(3)?,"path":r.get::<_,String>(4)?
        })))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let next = (items.len() > PAGE as usize).then(|| search.offset.saturating_add(PAGE));
    items.truncate(PAGE as usize);
    Ok(Json(json!({"items":items,"next":next})))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum TagMode {
    Add,
    Remove,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TagEdit {
    mode: TagMode,
    values: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Batch {
    books: Vec<String>,
    #[serde(default)]
    changes: Map<String, Value>,
    tag_edit: Option<TagEdit>,
    series_start: Option<u32>,
    #[serde(skip_serializing)]
    preview: Option<String>,
}

impl Batch {
    fn validate(&self) -> Result<()> {
        if self.books.is_empty() || self.books.len() > MAX_BOOKS {
            return Err(Error::bad("每批请选择 1 至 100 本书"));
        }
        let mut seen = HashSet::new();
        if self
            .books
            .iter()
            .any(|id| id.is_empty() || id.len() > 128 || !seen.insert(id))
        {
            return Err(Error::bad("选书编号重复或无效"));
        }
        if self.changes.is_empty() && self.tag_edit.is_none() && self.series_start.is_none() {
            return Err(Error::bad("请选择要修改的字段"));
        }
        if self.tag_edit.is_some() && self.changes.contains_key("tags")
            || self.series_start.is_some() && self.changes.contains_key("seriesIndex")
        {
            return Err(Error::bad("同一字段只能选择一种修改方式"));
        }
        Ok(())
    }

    fn overrides(&self, current: &Record, index: usize) -> Result<Map<String, Value>> {
        let mut patch = self.changes.clone();
        if let Some(edit) = &self.tag_edit {
            let values = normalized("tags", &json!(edit.values))?;
            let wanted = values.as_array().expect("normalized tags are an array");
            if wanted.is_empty() {
                return Err(Error::bad("请输入至少一个标签"));
            }
            let prior = current.fields.get("tags").and_then(Value::as_array);
            let mut updated = prior.cloned().unwrap_or_default();
            match edit.mode {
                TagMode::Add => {
                    for tag in wanted {
                        if !updated.contains(tag) {
                            updated.push(tag.clone());
                        }
                    }
                }
                TagMode::Remove => updated.retain(|tag| !wanted.contains(tag)),
            }
            if prior.map(Vec::as_slice).unwrap_or_default() != updated.as_slice() {
                patch.insert("tags".into(), json!(updated));
            }
        }
        if let Some(start) = self.series_start {
            patch.insert("seriesIndex".into(), json!(u64::from(start) + index as u64));
        }
        patched(current, &patch)
    }
}

fn stamp(hash: &mut Sha256, value: &impl Serialize) -> Result<()> {
    let data = serde_json::to_vec(value).map_err(Error::internal)?;
    hash.update((data.len() as u64).to_be_bytes());
    hash.update(data);
    Ok(())
}

fn differences(current: &Record, next: &Map<String, Value>) -> Map<String, Value> {
    let mut diff = Map::new();
    for key in current.overrides.keys().chain(next.keys()) {
        if current.overrides.get(key) == next.get(key) || diff.contains_key(key) {
            continue;
        }
        diff.insert(key.clone(),json!({
            "before":current.fields.get(key),"after":next.get(key).or_else(||current.base.get(key)),
            "wasManual":current.overrides.contains_key(key),"manual":next.contains_key(key)
        }));
    }
    diff
}

pub async fn preview(
    State(store): State<Store>,
    h: HeaderMap,
    Json(input): Json<Batch>,
) -> Result<Json<Value>> {
    process(store, session(&h)?, input, false).await
}
pub async fn apply(
    State(store): State<Store>,
    h: HeaderMap,
    Json(input): Json<Batch>,
) -> Result<Json<Value>> {
    process(store, session(&h)?, input, true).await
}

async fn process(store: Store, key: String, input: Batch, apply: bool) -> Result<Json<Value>> {
    store
        .work(move |db| edit_batch(db, &key, input, apply))
        .await
}

fn edit_batch(db: &mut Connection, key: &str, input: Batch, apply: bool) -> Result<Json<Value>> {
    let tx = db.transaction_with_behavior(if apply {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    })?;
    let actor = user(&tx, key)?;
    actor.require_admin()?;
    input.validate()?;
    // Bind both ends of the preview to this account, ordered selection and requested edits.
    // A lost reply can be retried when the complete resulting state still matches.
    let mut before = Sha256::new();
    stamp(&mut before, &(actor.id, &input))?;
    let mut after = before.clone();
    let mut writes = Vec::new();
    let mut items = Vec::new();
    for (i, id) in input.books.iter().enumerate() {
        let path: String = tx
            .query_row(
                "SELECT min(path) FROM shared_locations WHERE book=?",
                [id],
                |r| r.get::<_, Option<String>>(0),
            )?
            .ok_or_else(|| {
                Error(
                    StatusCode::NOT_FOUND,
                    "所选书籍已不在共享书库，请重新选书".into(),
                )
            })?;
        let current = record(&tx, actor.id, id)?;
        let next = input.overrides(&current, i)?;
        let changed = next != current.overrides;
        stamp(
            &mut before,
            &(
                id,
                &path,
                &current.base,
                &current.overrides,
                current.revision,
            ),
        )?;
        stamp(
            &mut after,
            &(
                id,
                &path,
                &current.base,
                &next,
                current.revision + i64::from(changed),
            ),
        )?;
        if !apply {
            items.push(json!({"id":id,"title":current.fields.get("title"),"path":path,"changes":differences(&current,&next)}));
        }
        if changed {
            writes.push((id, next));
        }
    }
    let initial = hex::encode(before.finalize());
    let result = hex::encode(after.finalize());
    let changed = writes.len();
    if !apply {
        return Ok(Json(
            json!({"items":items,"changed":changed,"preview":format!("{initial}.{result}")}),
        ));
    }
    let Some((expected, finished)) = input.preview.as_deref().and_then(|s| s.split_once('.'))
    else {
        return Err(Error::bad("请先预览本批修改"));
    };
    if changed == 0 && initial == finished {
        return Ok(Json(json!({"changed":0,"current":true})));
    }
    if initial != expected || result != finished {
        return Err(Error::conflict("选书或资料已变化，请重新预览后应用。"));
    }
    for (id, fields) in writes {
        write_overrides(&tx, id, None, actor.id, &fields)?;
    }
    tx.commit()?;
    Ok(Json(json!({"changed":changed,"current":false})))
}
