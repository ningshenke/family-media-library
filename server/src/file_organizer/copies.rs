//! Return only the signed-in member's organization of the requested copies.
//! Do not resolve a path or require a currently online original. A removed
//! or unavailable file can still have a download, including a hidden one.
use super::{Item, settings};
use crate::{
    auth::{preference_owner, session, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Copies {
    owner: String,
    items: Vec<Item>,
    revision: Option<String>,
}

#[derive(Deserialize)]
pub struct Options {
    comics: Option<u8>,
    visibility: Option<u8>,
}

pub async fn get(
    State(store): State<Store>,
    h: HeaderMap,
    Query(options): Query<Options>,
    Json(request): Json<Copies>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move |db| {
        let tx=db.transaction()?;
        let uid=user(&tx,&key)?.id;
        if preference_owner(&tx,uid)?!=request.owner{
            return Err(Error::conflict("账号已切换，请重新进入离线书房。"));
        }
        let (revision,_)=settings(&tx,uid)?;
        if request.revision.is_some_and(|r| r!=revision){
            return Err(Error::conflict("分组已变化，请重新同步。"));
        }
        let mut seen=HashSet::new();
        if request.items.is_empty() || request.items.len()>256 || request.items.iter().any(|i|
            !matches!(i.kind.as_str(),"books"|"videos"|"music"|"audiobooks") ||
            i.id.is_empty() || i.id.len()>128 ||
            !i.id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c,b'-'|b'_'|b':')) ||
            !seen.insert(i)){
            return Err(Error::bad("本机文件标识无效或数量过多。"));
        }
        let mut groups=BTreeMap::new();
        let mut rows=Vec::new();
        let mut hidden=tx.prepare("SELECT 1 FROM organizer_hidden WHERE owner=? AND kind=? AND item=?")?;
        let mut members=tx.prepare("SELECT g.id,g.category,g.name,g.hidden FROM organizer_members m
            JOIN organizer_groups g ON g.owner=m.owner AND g.id=m.group_id
            WHERE m.owner=? AND m.kind=? AND m.item=? ORDER BY g.id")?;
        for i in &request.items{
            let args=params![uid,i.kind,i.id];
            let individual=hidden.exists(args)?;
            let mut omitted=individual;
            let mut ids=Vec::new();
            let mut links=members.query(args)?;
            while let Some(row)=links.next()?{
                let id:i64=row.get(0)?;
                let category:String=row.get(1)?;
                let name:String=row.get(2)?;
                let masked=row.get::<_,bool>(3)?;
                omitted |= masked;
                groups.entry(id).or_insert_with(||{
                    let mut group=json!({"id":id,"category":category,"name":name});
                    if options.visibility==Some(1){ group["hidden"]=json!(masked); }
                    group
                });
                ids.push(id);
            }
            let mut result=json!({"kind":i.kind,"id":i.id,"groups":ids,"hidden":omitted});
            if options.visibility==Some(1){ result["individual"]=json!(individual); }
            rows.push(result);
        }
        if options.comics == Some(1) {
            crate::comic_series::copies::describe(&tx, uid, &mut rows)?;
        }
        Ok(Json(json!({"owner":request.owner,"revision":revision,"groups":groups.into_values().collect::<Vec<_>>(),"items":rows})))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    owner: String,
    revision: String,
    changes: Vec<Visibility>,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Visibility {
    File { file: Item, hidden: bool },
    Tag { tag: i64, hidden: bool },
}

// A disconnected device sends absolute choices, never toggles. A lost
// response can be reconciled by reading the individual and tag flags.
pub async fn visibility(
    State(store): State<Store>,
    h: HeaderMap,
    Json(batch): Json<Batch>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            super::begin_edit(&tx, uid, &batch.owner, &batch.revision)?;
            if batch.changes.is_empty() || batch.changes.len() > 200 {
                return Err(Error::bad("每次可同步 1 到 200 项隐藏设置。"));
            }
            let mut files = HashSet::new();
            let mut tags = HashSet::new();
            for change in batch.changes {
                match change {
                    Visibility::File { file, hidden } => {
                        super::edit_files(&tx, uid, None, hidden, std::slice::from_ref(&file))?;
                        if !files.insert(file) {
                            return Err(Error::bad("请合并同一文件的隐藏设置。"));
                        }
                    }
                    Visibility::Tag { tag, hidden } => {
                        if !tags.insert(tag) {
                            return Err(Error::bad("请合并同一标签的隐藏设置。"));
                        }
                        let change = super::Change::HideTag { group: tag, hidden };
                        super::apply(&tx, uid, &super::View::default(), change)?;
                    }
                }
            }
            let (revision, _) = settings(&tx, uid)?;
            tx.commit()?;
            Ok(Json(json!({"owner":batch.owner,"revision":revision})))
        })
        .await
}
