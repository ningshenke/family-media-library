pub mod batch;

use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    library::available,
};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};

// ?1 is the current reader. Local records are shared, network catalogue entries
// keep their common source data and each reader's corrections independently.
pub const CATALOG: &str = "WITH catalog AS (
    SELECT b.id,b.format,b.pages,coalesce(json_extract(o.fields,'$.title'),b.title) AS title,
           json_patch(b.base,coalesce(o.fields,'{}')) AS fields,
           b.base,coalesce(o.fields,'{}') AS overrides, coalesce(o.revision,0) AS revision
    FROM book_base b LEFT JOIN book_overrides o ON o.book=b.id
    AND o.scope=CASE WHEN b.format='network' THEN ?1 ELSE 0 END)";

pub(crate) fn decode<T: DeserializeOwned>(raw: String) -> rusqlite::Result<T> {
    serde_json::from_str(&raw).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })
}

pub fn effective_title(db: &Connection, uid: i64, id: &str) -> Result<String> {
    Ok(db.query_row(
        &format!("{CATALOG} SELECT title FROM catalog WHERE id=?2"),
        params![uid, id],
        |r| r.get(0),
    )?)
}

#[derive(Serialize)]
pub struct Record {
    pub fields: Map<String, Value>,
    cover: crate::covers::Cover,
    base: Map<String, Value>,
    overrides: Map<String, Value>,
    revision: i64,
    format: String,
}

pub fn record(db: &Connection, uid: i64, id: &str) -> Result<Record> {
    let query =
        format!("{CATALOG} SELECT fields,base,overrides,revision,format FROM catalog WHERE id=?2");
    let cover = crate::covers::state(db, uid, id)?;
    Ok(db.query_row(&query, params![uid, id], |row| {
        Ok(Record {
            cover,
            fields: decode(row.get(0)?)?,
            base: decode(row.get(1)?)?,
            overrides: decode(row.get(2)?)?,
            revision: row.get(3)?,
            format: row.get(4)?,
        })
    })?)
}

pub async fn get(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Record>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            available(db, uid, &id)?;
            record(db, uid, &id).map(Json)
        })
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    revision: i64,
    changes: Map<String, Value>,
}
fn text(value: &Value, limit: usize, multiline: bool) -> Result<String> {
    let value = value
        .as_str()
        .ok_or_else(|| Error::bad("文字字段需要字符串"))?
        .trim();
    if value.chars().count() > limit
        || value
            .chars()
            .any(|c| c.is_control() && !(multiline && matches!(c, '\n' | '\r' | '\t')))
    {
        return Err(Error::bad("文字过长或包含无效控制字符"));
    }
    Ok(value.to_owned())
}
fn normalized(key: &str, value: &Value) -> Result<Value> {
    let limit = match key {
        "title" | "author" | "publisher" | "series" => 500,
        "language" | "pubdate" | "isbn" => 100,
        "description" => 8000,
        "seriesIndex" | "tags" => 0,
        _ => return Err(Error::bad("未知书籍资料字段")),
    };
    if value.is_null() {
        return Ok(Value::Null);
    }
    match key {
        "tags" => {
            let values = value
                .as_array()
                .filter(|a| a.len() <= 64)
                .ok_or_else(|| Error::bad("最多 64 个标签"))?;
            let mut tags = Vec::new();
            for value in values {
                let tag = text(value, 100, false)?;
                if !tag.is_empty() && !tags.contains(&tag) {
                    tags.push(tag)
                }
            }
            Ok(json!(tags))
        }
        "seriesIndex" if value.is_number() => Ok(value.clone()),
        "seriesIndex" => Err(Error::bad("系列序号需要数字")),
        _ => {
            let s = text(value, limit, key == "description")?;
            if key == "title" && s.is_empty() {
                return Err(Error::bad("请输入书名或恢复原值"));
            }
            Ok(Value::String(s))
        }
    }
}

fn patched(current: &Record, changes: &Map<String, Value>) -> Result<Map<String, Value>> {
    let mut overrides = current.overrides.clone();
    for (field, value) in changes {
        let value = normalized(field, value)?;
        if value.is_null() {
            overrides.remove(field);
        } else {
            overrides.insert(field.clone(), value);
        }
    }
    Ok(overrides)
}

fn write_overrides(
    db: &Connection,
    id: &str,
    owner: Option<i64>,
    editor: i64,
    fields: &Map<String, Value>,
) -> Result<()> {
    db.execute(
        "INSERT INTO book_overrides(book,owner,fields,revision,editor) VALUES(?,?,?,1,?)
         ON CONFLICT(book,scope) DO UPDATE SET fields=excluded.fields,editor=excluded.editor,revision=revision+1",
        params![id,owner,serde_json::to_string(fields).map_err(Error::internal)?,editor],
    )?;
    Ok(())
}

pub async fn edit(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(edit): Json<Edit>,
) -> Result<Json<Record>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let actor = user(&tx, &key)?;
            available(&tx, actor.id, &id)?;
            let current = record(&tx, actor.id, &id)?;
            let owner = if current.format == "network" {
                Some(actor.id)
            } else {
                actor.require_admin()?;
                None
            };

            if edit.changes.is_empty() {
                return Err(Error::bad("请选择要修改的字段"));
            }
            let overrides = patched(&current, &edit.changes)?;
            if edit.revision < 0 || edit.revision > current.revision {
                return Err(Error::conflict("资料版本无效，请重新载入"));
            }
            if overrides == current.overrides {
                return Ok(Json(current));
            }
            if edit.revision != current.revision {
                return Err(Error::conflict("书籍资料已更新，请核对最新资料后保存"));
            }

            write_overrides(&tx, &id, owner, actor.id, &overrides)?;
            let saved = record(&tx, actor.id, &id)?;
            tx.commit()?;
            Ok(Json(saved))
        })
        .await
}
