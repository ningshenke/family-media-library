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
use rusqlite::{Connection, OptionalExtension, params};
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
    sequence: Option<u8>,
    visibility: Option<u8>,
    directory: Option<u8>,
    manage: Option<u8>,
    availability: Option<u8>,
    titles: Option<u8>,
}

// Labels are opt-in for the paused local queue. Keep the ordinary copy
// protocol ID-only, and use the same catalog titles as the file browser.
// The caller checks personal visibility and current access in this transaction.
fn queue_title(db: &Connection, item: &Item) -> Result<Option<String>> {
    let books;
    let sql = match item.kind.as_str() {
        "books" => {
            books = format!("{} SELECT title FROM catalog WHERE id=?1", super::CATALOG);
            &books
        }
        "videos" => "SELECT title FROM video_editions WHERE id=?1",
        _ => "SELECT title FROM audio_display WHERE id=?1",
    };
    Ok(db
        .prepare_cached(sql)?
        .query_row([&item.id], |r| r.get(0))
        .optional()?)
}

pub(crate) fn device_group(id: i64) -> bool {
    (-9_007_199_254_740_991..=-4_503_599_627_370_496).contains(&id)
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
        let directory_only=options.directory==Some(1) && options.manage==Some(1);
        if (request.items.is_empty() && !directory_only) || request.items.len()>256 || request.items.iter().any(|i|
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
            if options.availability==Some(1) {
                let available=super::can_organize(&tx,uid,i)?;
                result["available"]=json!(available);
                if available && !omitted && options.titles==Some(1) {
                    result["title"]=json!(queue_title(&tx,i)?);
                }
            }
            rows.push(result);
        }
        if options.sequence == Some(1) {
            super::comics::describe_order(&tx,uid,&mut rows)?;
        }
        if options.comics == Some(1) {
            crate::comic_series::copies::describe(&tx, uid, &mut rows)?;
        }
        let mut result=json!({"owner":request.owner,"revision":revision,"groups":groups.into_values().collect::<Vec<_>>(),"items":rows});
        if options.sequence==Some(1){result["issueOrder"]=json!(true);}
        // Only the first batch asks for destinations, including empty groups.
        // Never expose the titles, IDs or counts of other catalog items.
        if options.directory==Some(1) {
            let mut q=tx.prepare("SELECT g.id,g.name,g.category,g.hidden,c.group_id IS NOT NULL
                FROM organizer_groups g LEFT JOIN personal_comics c ON c.owner=g.owner AND c.group_id=g.id
                WHERE g.owner=? ORDER BY g.id")?;
            let rows=q.query_map([uid],|r|Ok(json!({
                "id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,
                "category":r.get::<_,String>(2)?,"hidden":r.get::<_,bool>(3)?,
                "manual":r.get::<_,bool>(4)?
            })))?;
            result["groupManagement"]=json!(true);
            result["directory"]=json!(rows.collect::<rusqlite::Result<Vec<_>>>()?);
        }
        Ok(Json(result))
    }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    owner: String,
    revision: String,
    changes: Vec<DeviceChange>,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum DeviceChange {
    File {
        file: Item,
        hidden: bool,
    },
    Tag {
        tag: i64,
        hidden: bool,
    },
    Membership {
        file: Item,
        group: i64,
        member: bool,
    },
    Sequence {
        sequence: i64,
        version: String,
        moves: Vec<(String, u32, u32)>,
    },
    Rename {
        rename: i64,
        name: String,
    },
    Remove {
        remove: i64,
    },
    Create {
        create: i64,
        category: String,
        name: String,
    },
}

// A disconnected device sends absolute choices, never toggles. A lost
// response can be reconciled by reading back group IDs and memberships.
pub async fn save(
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
            let count:usize=batch.changes.iter().map(|c| match c {
                DeviceChange::Sequence { moves, .. } => moves.len().max(1),
                _ => 1,
            }).sum();
            if batch.changes.is_empty() || count > 200 {
                return Err(Error::bad("每次可同步 1 到 200 项整理设置。"));
            }
            let mut files = HashSet::new();
            let mut tags = HashSet::new();
            let mut links = HashSet::new();
            // One final identity change per group. Reject contradictory edits
            // regardless of wire order, including remove and re-create by ID.
            let mut groups = HashSet::new();
            let mut removed = HashSet::new();
            for change in &batch.changes {
                let id = match change {
                    DeviceChange::Sequence { sequence, .. } => *sequence,
                    DeviceChange::Rename { rename, .. } => *rename,
                    DeviceChange::Create { create, .. } => *create,
                    DeviceChange::Remove { remove } => {
                        removed.insert(*remove);
                        *remove
                    }
                    _ => continue,
                };
                if !groups.insert(id) {
                    return Err(Error::bad("同一分组只能提交一次新建、改名、移除或调序。"));
                }
            }
            for change in batch.changes {
                match change {
                    DeviceChange::Create { create, category, name } => {
                        // SQLite allocates positive IDs for online groups. A random
                        // negative JS-safe integer remains stable on replay, even
                        // after a lost acknowledgement or a concurrent rename.
                        if !device_group(create)
                            || !matches!(category.as_str(), "tag" | "folder")
                        {
                            return Err(Error::bad("本机分组标识或类型无效。"));
                        }
                        if tx.execute(
                            "INSERT OR IGNORE INTO organizer_groups(id,owner,category,name) VALUES(?,?,?,?)",
                            params![create, uid, category, super::check_name(&name)?],
                        )? == 0 {
                            return Err(Error::bad("分组名称或标识已被使用。"));
                        }
                    }
                    DeviceChange::Sequence {sequence,version,moves} => {
                        super::comics::move_offline(&tx,uid,sequence,&version,moves)?;
                    }
                    DeviceChange::Rename { rename: group, name } => {
                        if super::comics::active(&tx, uid, group)? {
                            return Err(Error::bad("请在我的文件中调整漫画合集。"));
                        }
                        super::apply(&tx, uid, &super::View::default(), super::Change::Rename { group, name })?;
                    }
                    DeviceChange::Remove { remove: group } => {
                        if super::comics::active(&tx, uid, group)? {
                            return Err(Error::bad("请在我的文件中调整漫画合集。"));
                        }
                        super::apply(&tx, uid, &super::View::default(), super::Change::Remove { group })?;
                    }
                    DeviceChange::Membership { file, group, member } => {
                        if removed.contains(&group) {
                            return Err(Error::bad("不能同时移除分组并调整成员。"));
                        }
                        if super::comics::active(&tx, uid, group)? {
                            return Err(Error::bad("请在我的文件中调整漫画合集。"));
                        }
                        super::edit_files(&tx, uid, Some(group), member, std::slice::from_ref(&file))?;
                        if !links.insert((group, file)) {
                            return Err(Error::bad("请合并同一文件在同一分组的更改。"));
                        }
                    }
                    DeviceChange::File { file, hidden } => {
                        super::edit_files(&tx, uid, None, hidden, std::slice::from_ref(&file))?;
                        if !files.insert(file) {
                            return Err(Error::bad("请合并同一文件的隐藏设置。"));
                        }
                    }
                    DeviceChange::Tag { tag, hidden } => {
                        if removed.contains(&tag) {
                            return Err(Error::bad("不能同时移除标签并修改隐藏设置。"));
                        }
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
