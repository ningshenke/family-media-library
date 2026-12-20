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
            let mut omitted=hidden.exists(args)?;
            let mut ids=Vec::new();
            let mut links=members.query(args)?;
            while let Some(row)=links.next()?{
                let id:i64=row.get(0)?;
                let category:String=row.get(1)?;
                let name:String=row.get(2)?;
                omitted |= row.get::<_,bool>(3)?;
                groups.entry(id).or_insert_with(||json!({"id":id,"category":category,"name":name}));
                ids.push(id);
            }
            rows.push(json!({"kind":i.kind,"id":i.id,"groups":ids,"hidden":omitted}));
        }
        if options.comics == Some(1) {
            crate::comic_series::copies::describe(&tx, uid, &mut rows)?;
        }
        Ok(Json(json!({"owner":request.owner,"revision":revision,"groups":groups.into_values().collect::<Vec<_>>(),"items":rows})))
    }).await
}
