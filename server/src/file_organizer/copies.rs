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
    #[serde(rename = "issueGuides")]
    issue_guides: Option<u8>,
    #[serde(rename = "issueKeys")]
    issue_keys: Option<u8>,
    sequence: Option<u8>,
    rosters: Option<u8>,
    conversion: Option<u8>,
    transfers: Option<u8>,
    covers: Option<u8>,
    #[serde(rename = "coverEdits")]
    cover_edits: Option<u8>,
    visibility: Option<u8>,
    directory: Option<u8>,
    manage: Option<u8>,
    availability: Option<u8>,
    titles: Option<u8>,
}

// Labels are opt-in for the paused local queue. Keep the ordinary copy
// protocol ID-only, and use the same catalog titles as the file browser.
// The caller checks personal visibility and current access in this transaction.
pub(super) fn queue_title(db: &Connection, item: &Item) -> Result<Option<String>> {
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
        if options.conversion==Some(1) {
            db.create_collation("file_number", crate::comic::natural)?;
        }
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
        let covers=options.covers==Some(1);
        let editable=covers && options.cover_edits==Some(1);
        // Cover hints only refer to the caller's requested copies. Never
        // describe a hidden selection or send another member as a fallback.
        let mut archived=tx.prepare("SELECT 1 FROM archived_media WHERE kind=? AND item=?")?;
        let mut eligible=tx.prepare("SELECT 1 FROM books b
            WHERE b.id=? AND b.format IN ('pdf','cbz','comic-dir')
            AND EXISTS(SELECT 1 FROM shared_locations l WHERE l.book=b.id)")?;
        let mut members=tx.prepare("SELECT g.id,g.category,g.name,g.hidden,
            CASE WHEN ?4 THEN EXISTS(SELECT 1 FROM organizer_covers c
                WHERE c.owner=m.owner AND c.group_id=m.group_id AND c.kind=m.kind AND c.item=m.item)
            ELSE 0 END FROM organizer_members m
            JOIN organizer_groups g ON g.owner=m.owner AND g.id=m.group_id
            WHERE m.owner=?1 AND m.kind=?2 AND m.item=?3 ORDER BY g.id")?;
        for i in &request.items{
            let args=params![uid,i.kind,i.id];
            let individual=hidden.exists(args)?;
            let mut omitted=individual;
            let mut ids=Vec::new();
            let mut picked=Vec::new();
            let mut links=members.query(params![uid,i.kind,i.id,covers])?;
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
                if row.get::<_,bool>(4)? {picked.push(id);}
                ids.push(id);
            }
            let mut result=json!({"kind":i.kind,"id":i.id,"groups":ids,"hidden":omitted});
            if options.rosters==Some(1) && i.kind=="books" {
                result["rosterFile"]=json!(eligible.exists([&i.id])?);
            }
            if options.visibility==Some(1){ result["individual"]=json!(individual); }
            if options.availability==Some(1) || (covers && !omitted) {
                let available=super::can_organize(&tx,uid,i)?;
                if covers && !omitted && available && !archived.exists(params![i.kind,i.id])? {
                    result["coverFor"]=json!(picked);
                }
                if options.availability==Some(1) {
                    result["available"]=json!(available);
                    if available && !omitted && options.titles==Some(1) {
                        result["title"]=json!(queue_title(&tx,i)?);
                    }
                }
            }
            rows.push(result);
        }
        if options.sequence == Some(1) {
            super::comics::describe_order(&tx,uid,&mut rows)?;
        }
        let guides=if options.comics==Some(1) {
            crate::comic_series::copies::describe(&tx, uid, &mut rows, options.issue_guides==Some(1), options.issue_keys==Some(1))?
        }else{Vec::new()};
        let mut result=json!({"owner":request.owner,"revision":revision,"groups":groups.into_values().collect::<Vec<_>>(),"items":rows});
        if !guides.is_empty(){result["issueGuides"]=json!(guides);}
        if editable {result["coverEdits"]=json!(true);}
        if options.sequence==Some(1){result["issueOrder"]=json!(true);}
        if options.rosters==Some(1) && options.sequence==Some(1){
            result["issueRosters"]=json!(true);
            result["issueTransfers"]=json!(true);
            result["issueCreation"]=json!(true);
        }
        if options.transfers==Some(1){result["folderMoves"]=json!(true);}
        // Only the first batch asks for destinations, including empty groups.
        // No titles or IDs of other items. Opt-in order previews include totals.
        if options.directory==Some(1) {
            let mut q=tx.prepare("SELECT g.id,g.name,g.category,g.hidden,c.group_id IS NOT NULL,
                CASE WHEN p.group_id IS NULL THEN 'auto' WHEN p.item IS NULL THEN 'icon' ELSE 'pick' END
                FROM organizer_groups g LEFT JOIN personal_comics c ON c.owner=g.owner AND c.group_id=g.id
                LEFT JOIN organizer_covers p ON p.owner=g.owner AND p.group_id=g.id
                WHERE g.owner=? ORDER BY g.id")?;
            let rows=q.query_map([uid],|r|{
                let mut group=json!({
                    "id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,
                    "category":r.get::<_,String>(2)?,"hidden":r.get::<_,bool>(3)?,
                    "manual":r.get::<_,bool>(4)?
                });
                if covers {
                    let mode=r.get::<_,String>(5)?;
                    group["iconOnly"]=json!(mode=="icon");
                    // A nonlocal or hidden choice is only a mode. No ID or label.
                    if editable {group["coverMode"]=json!(mode);}
                }
                Ok(group)
            })?;
            result["groupManagement"]=json!(true);
            let mut directory=rows.collect::<rusqlite::Result<Vec<_>>>()?;
            if options.rosters==Some(1) && options.sequence==Some(1){
                for group in &mut directory {
                    if group["manual"]==true {
                        let id=group["id"].as_i64().ok_or_else(||Error::bad("合集编号无效。"))?;
                        group["roster"]=super::comics::roster(&tx,uid,id,group["name"].as_str().unwrap_or_default())?;
                    }
                }
            }
            result["directory"]=json!(directory);
        }
        if options.conversion==Some(1) && options.rosters==Some(1) && options.sequence==Some(1) {
            super::comics::describe_conversions(&tx, uid, &mut result)?;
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
    Cover {
        cover: i64,
        mode: super::covers::Mode,
        selected: Option<Item>,
    },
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
    Transfer {
        transfer: i64,
        into: i64,
        entries: Vec<Item>,
        name: Option<String>,
    },
    Convert {
        convert: i64,
        enabled: bool,
        version: String,
    },
    NewSeries {
        collection: i64,
        name: String,
        chapters: Vec<String>,
    },
    Relocate {
        relocate: i64,
        into: i64,
        version: String,
        #[serde(rename = "targetVersion")]
        target_version: String,
        issues: Vec<(String, u32)>,
    },
    Roster {
        roster: i64,
        version: String,
        detach: Vec<(String, u32)>,
        append: Vec<String>,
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

fn create_on_device(db: &Connection, uid: i64, id: i64, category: &str, name: &str) -> Result<()> {
    // A negative, device-generated ID also identifies a new destination
    // when the response is lost. Never resolve a folder by its name.
    if !device_group(id) || !matches!(category, "tag" | "folder") {
        return Err(Error::bad("本机分组标识或类型无效。"));
    }
    if db.execute(
        "INSERT OR IGNORE INTO organizer_groups(id,owner,category,name) VALUES(?,?,?,?)",
        params![id, uid, category, super::check_name(name)?],
    )? == 0
    {
        return Err(Error::bad("分组名称或标识已被使用。"));
    }
    Ok(())
}

fn transfer_files(
    db: &Connection,
    uid: i64,
    source: i64,
    target: i64,
    entries: &[Item],
    name: Option<&str>,
) -> Result<()> {
    if entries.is_empty() || source == target {
        return Err(Error::bad("请选择文件和另一个虚拟文件夹。"));
    }
    if let Some(name) = name {
        create_on_device(db, uid, target, "folder", name)?;
    }
    for group in [source, target] {
        if super::group_type(db, uid, group)? != "folder" || super::comics::active(db, uid, group)?
        {
            return Err(Error::bad("只能在普通虚拟文件夹之间移动。"));
        }
    }
    let mut member = db.prepare(
        "SELECT 1 FROM organizer_members WHERE owner=? AND kind=? AND item=? AND group_id=?",
    )?;
    super::validate_files(db, uid, entries)?;
    for item in entries {
        if !member.exists(params![uid, item.kind, item.id, source])? {
            return Err(Error::conflict("来源文件夹的成员已变化，请核对后再移动。"));
        }
    }
    super::write_files(db, uid, Some(target), true, entries)?;
    super::write_files(db, uid, Some(source), false, entries)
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
            if batch
                .changes
                .iter()
                .any(|e| matches!(e, DeviceChange::Convert { .. }))
            {
                db.create_collation("file_number", crate::comic::natural)?;
            }
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            super::begin_edit(&tx, uid, &batch.owner, &batch.revision)?;
            let count: usize = batch
                .changes
                .iter()
                .map(|c| match c {
                    DeviceChange::NewSeries { chapters, .. } => chapters.len() + 1,
                    DeviceChange::Relocate { issues, .. } => issues.len().max(1),
                    DeviceChange::Roster { detach, append, .. } => {
                        (detach.len() + append.len()).max(1)
                    }
                    DeviceChange::Sequence { moves, .. } => moves.len().max(1),
                    DeviceChange::Transfer { entries, name, .. } => {
                        entries.len().max(1) + usize::from(name.is_some())
                    }
                    _ => 1,
                })
                .sum();
            if batch.changes.is_empty() || count > 200 {
                return Err(Error::bad("每次可同步 1 到 200 项整理设置。"));
            }
            let mut files = HashSet::new();
            let mut tags = HashSet::new();
            let mut links = HashSet::new();
            let mut roster_files = HashSet::new();
            // One final identity change per group. Reject contradictory edits
            // regardless of wire order, including remove and re-create by ID.
            let mut groups = HashSet::new();
            let mut removed = HashSet::new();
            let converting = batch.changes.iter().find_map(|e| {
                if let DeviceChange::Convert { convert, .. } = e {
                    Some(*convert)
                } else {
                    None
                }
            });
            if let Some(id) = converting {
                // An undownloaded issue can also belong to another folder.
                // Keep the reviewed whole-folder transition independent.
                if batch.changes.iter().any(|e| match e {
                    DeviceChange::Convert { convert, .. } => id != *convert,
                    DeviceChange::Transfer { transfer, into, .. } => id == *transfer || id == *into,
                    DeviceChange::Membership { group, .. } => id == *group,
                    DeviceChange::Sequence { .. }
                    | DeviceChange::Roster { .. }
                    | DeviceChange::Relocate { .. }
                    | DeviceChange::NewSeries { .. } => true,
                    _ => false,
                }) {
                    return Err(Error::bad("请单独同步本次合集转换。"));
                }
            }
            for change in &batch.changes {
                let id = match change {
                    DeviceChange::Transfer {
                        transfer,
                        into,
                        entries,
                        name,
                    } => {
                        for file in entries {
                            if !links.insert((*transfer, file)) || !links.insert((*into, file)) {
                                return Err(Error::bad("同一分组的文件不能重复调整。"));
                            }
                        }
                        if name.is_none() {
                            continue;
                        }
                        *into
                    }
                    DeviceChange::Membership { file, group, .. } => {
                        if !links.insert((*group, file)) {
                            return Err(Error::bad("请合并同一文件在同一分组的更改。"));
                        }
                        continue;
                    }
                    DeviceChange::NewSeries {
                        collection,
                        chapters,
                        ..
                    } => {
                        if chapters.len() < 2 || chapters.iter().any(|id| !roster_files.insert(id))
                        {
                            return Err(Error::bad("新合集至少需要两话，且分话不能重复使用。"));
                        }
                        *collection
                    }
                    DeviceChange::Relocate {
                        relocate,
                        into,
                        issues,
                        ..
                    } => {
                        // Both complete orders are guarded by this one operation.
                        if relocate == into || issues.is_empty() || !groups.insert(*into) {
                            return Err(Error::bad("请选择分话和另一套尚未调整的合集。"));
                        }
                        for (book, _) in issues {
                            if !roster_files.insert(book) {
                                return Err(Error::bad("同一分话不能重复移动。"));
                            }
                        }
                        *relocate
                    }
                    DeviceChange::Roster {
                        roster,
                        detach,
                        append,
                        ..
                    } => {
                        for item in detach.iter().map(|(id, _)| id).chain(append) {
                            if !roster_files.insert(item) {
                                return Err(Error::bad("同一分话不能重复调整所属合集。"));
                            }
                        }
                        *roster
                    }
                    DeviceChange::Convert { convert, .. } => *convert,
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
            let mut covers = BTreeMap::new();
            for change in batch.changes {
                match change {
                    DeviceChange::Convert {
                        convert,
                        enabled,
                        version,
                    } => {
                        super::comics::convert(&tx, uid, convert, enabled, &version)?;
                    }
                    DeviceChange::Cover {
                        cover,
                        mode,
                        selected,
                    } => {
                        if removed.contains(&cover)
                            || covers.insert(cover, (mode, selected)).is_some()
                        {
                            return Err(Error::bad("不能重复更改封面或同时移除该分组。"));
                        }
                    }
                    DeviceChange::Create {
                        create,
                        category,
                        name,
                    } => {
                        create_on_device(&tx, uid, create, &category, &name)?;
                    }
                    DeviceChange::Transfer {
                        transfer,
                        into,
                        entries,
                        name,
                    } => {
                        if removed.contains(&transfer) || removed.contains(&into) {
                            return Err(Error::bad("不能同时移动文件和移除相关文件夹。"));
                        }
                        transfer_files(&tx, uid, transfer, into, &entries, name.as_deref())?;
                    }
                    DeviceChange::NewSeries {
                        collection,
                        name,
                        chapters,
                    } => {
                        super::comics::validate_title(&name)?;
                        create_on_device(&tx, uid, collection, "folder", &name)?;
                        // Enable the empty folder first so append uses the order
                        // chosen on the device, including non-numeric titles.
                        tx.execute(
                            "INSERT INTO personal_comics(owner,group_id) VALUES(?,?)",
                            [uid, collection],
                        )?;
                        let files: Vec<_> = chapters
                            .into_iter()
                            .map(|id| Item {
                                kind: "books".into(),
                                id,
                            })
                            .collect();
                        super::edit_files(&tx, uid, Some(collection), true, &files)?;
                    }
                    DeviceChange::Relocate {
                        relocate,
                        into,
                        version,
                        target_version,
                        issues,
                    } => {
                        // The original slots and both versions must still match. If
                        // appending fails, dropping the transaction restores every
                        // source slot, folder link and cover selection.
                        let append = issues.iter().map(|(id, _)| id.clone()).collect();
                        super::comics::edit_roster(&tx, uid, relocate, &version, issues, vec![])?;
                        super::comics::edit_roster(
                            &tx,
                            uid,
                            into,
                            &target_version,
                            vec![],
                            append,
                        )?;
                    }
                    DeviceChange::Roster {
                        roster,
                        version,
                        detach,
                        append,
                    } => {
                        super::comics::edit_roster(&tx, uid, roster, &version, detach, append)?;
                    }
                    DeviceChange::Sequence {
                        sequence,
                        version,
                        moves,
                    } => {
                        super::comics::move_offline(&tx, uid, sequence, &version, moves)?;
                    }
                    DeviceChange::Rename {
                        rename: group,
                        name,
                    } => {
                        if super::comics::active(&tx, uid, group)? {
                            return Err(Error::bad("请在我的文件中调整漫画合集。"));
                        }
                        super::apply(
                            &tx,
                            uid,
                            &super::View::default(),
                            super::Change::Rename { group, name },
                        )?;
                    }
                    DeviceChange::Remove { remove: group } => {
                        if super::comics::active(&tx, uid, group)? {
                            return Err(Error::bad("请在我的文件中调整漫画合集。"));
                        }
                        super::apply(
                            &tx,
                            uid,
                            &super::View::default(),
                            super::Change::Remove { group },
                        )?;
                    }
                    DeviceChange::Membership {
                        file,
                        group,
                        member,
                    } => {
                        if removed.contains(&group) {
                            return Err(Error::bad("不能同时移除分组并调整成员。"));
                        }
                        if super::comics::active(&tx, uid, group)? {
                            return Err(Error::bad("请在我的文件中调整漫画合集。"));
                        }
                        super::edit_files(
                            &tx,
                            uid,
                            Some(group),
                            member,
                            std::slice::from_ref(&file),
                        )?;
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
            // Resolve the final membership and visibility, including folders
            // created offline, regardless of input order. One failure aborts
            // the whole transaction, including the organizer revision.
            for (group, (mode, selected)) in covers {
                super::covers::set(&tx, uid, group, mode, selected)?;
            }
            let (revision, _) = settings(&tx, uid)?;
            tx.commit()?;
            Ok(Json(json!({"owner":batch.owner,"revision":revision})))
        })
        .await
}
