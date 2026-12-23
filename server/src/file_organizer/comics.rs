//! The organizer revision and its immediate transaction cover both folder
//! membership and the numbering shown by all comic readers.
use super::{Item, group_type};
use crate::db::{Error, Result};
use rusqlite::{Connection, OptionalExtension, params};

pub(super) fn active(db: &Connection, uid: i64, id: i64) -> Result<bool> {
    Ok(db
        .prepare("SELECT 1 FROM personal_comics WHERE owner=? AND group_id=?")?
        .exists([uid, id])?)
}

pub(super) fn validate_title(name: &str) -> Result<()> {
    if name.contains(['/', '\\']) {
        return Err(Error::bad("漫画合集名称不能包含斜杠。请先重命名文件夹。"));
    }
    Ok(())
}

// Conversion previews and creation must use the same title and tie-breaker.
// A LEFT JOIN on metadata::CATALOG materializes the entire catalog for every
// folder. Only its title projection is needed, so start at the member index
// and look up the book and shared override by primary key. These are the
// real members, including those omitted from the current browsing view.
const FOLDER_ORDER: &str = "
    SELECT m.kind, m.item,
           m.kind='books' AND coalesce(b.format IN ('pdf','cbz','comic-dir'),0)
               AND EXISTS(SELECT 1 FROM main.shared_locations l WHERE l.book=m.item),
           EXISTS(SELECT 1 FROM personal_issues i
                  WHERE i.owner=m.owner AND i.item=m.item AND i.group_id<>m.group_id)
    FROM organizer_members m
    LEFT JOIN main.books b ON m.kind='books' AND b.id=m.item
    LEFT JOIN book_overrides o ON o.book=b.id AND o.scope=0
    WHERE m.owner=?1 AND m.group_id=?2
    ORDER BY coalesce(json_extract(o.fields,'$.title'),b.title) COLLATE file_number, m.item";

pub(super) fn set(db: &Connection, uid: i64, id: i64, enabled: bool) -> Result<()> {
    if group_type(db, uid, id)? != "folder" {
        return Err(Error::bad("请先选择虚拟文件夹。"));
    }
    if enabled == active(db, uid, id)? {
        return Ok(());
    }
    if !enabled {
        db.execute(
            "DELETE FROM personal_comics WHERE owner=? AND group_id=?",
            [uid, id],
        )?;
        return Ok(());
    }
    let name: String = db.query_row(
        "SELECT name FROM organizer_groups WHERE owner=? AND id=?",
        [uid, id],
        |r| r.get(0),
    )?;
    validate_title(&name)?;
    // Use the complete membership, not the current page, filter or hidden
    // view. A hidden book keeps its number until the member restores it.
    let mut q = db.prepare(FOLDER_ORDER)?;
    let files = q
        .query_map([uid, id], |r| {
            Ok(Item {
                kind: r.get(0)?,
                id: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if files.len() < 2 {
        return Err(Error::bad("请先加入至少两个分话文件。"));
    }
    db.execute(
        "INSERT INTO personal_comics(owner,group_id) VALUES(?,?)",
        [uid, id],
    )?;
    append(db, uid, id, &files)
}

pub(super) fn append(db: &Connection, uid: i64, id: i64, files: &[Item]) -> Result<()> {
    let mut last: i64 = db.query_row(
        "SELECT coalesce(max(position),0) FROM personal_issues WHERE owner=? AND group_id=?",
        [uid, id],
        |r| r.get(0),
    )?;
    let mut eligible = db.prepare(
        "SELECT 1 FROM books b WHERE b.id=? AND b.format IN ('pdf','cbz','comic-dir')
        AND EXISTS (SELECT 1 FROM shared_locations l WHERE l.book=b.id)",
    )?;
    let mut assigned =
        db.prepare("SELECT group_id FROM personal_issues WHERE owner=? AND item=?")?;
    let mut add =
        db.prepare("INSERT INTO personal_issues(owner,group_id,item,position) VALUES(?,?,?,?)")?;
    for f in files {
        if f.kind != "books" || !eligible.exists([&f.id])? {
            return Err(Error::bad(
                "合集只能包含可用的本地 PDF、CBZ 或图片目录。请检查整个文件夹。",
            ));
        }
        if let Some(group) = assigned
            .query_row(params![uid, f.id], |r| r.get::<_, i64>(0))
            .optional()?
        {
            if group != id {
                return Err(Error::conflict(
                    "已有分话属于另一套手动合集。请先从原合集移出，普通文件夹不受影响。",
                ));
            }
            continue;
        }
        last += 1;
        add.execute(params![uid, id, f.id, last])?;
    }
    Ok(())
}

pub(super) fn order(
    db: &Connection,
    uid: i64,
    id: i64,
    movement: Option<(String, u32)>,
) -> Result<()> {
    let rows = ordered(db, uid, id)?;
    apply_order(
        db,
        uid,
        id,
        rows,
        movement.into_iter().map(|(item, to)| (item, None, to)),
    )
}

type Positions = Vec<(String, i64)>;

fn ordered(db: &Connection, uid: i64, id: i64) -> Result<Positions> {
    let mut q = db.prepare(
        "SELECT item,position FROM personal_issues
         WHERE owner=? AND group_id=? ORDER BY position,item",
    )?;
    let rows = q
        .query_map([uid, id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

// A missing or hidden issue still owns a slot. Bind the device's moves to
// the *whole* order, without returning the remaining IDs or their titles.
fn version(rows: &Positions) -> String {
    let mut bytes = Vec::new();
    for (item, position) in rows {
        bytes.extend(position.to_le_bytes());
        bytes.extend((item.len() as u64).to_le_bytes());
        bytes.extend(item.as_bytes());
    }
    crate::auth::digest(&bytes)
}

/// Describe the whole sequence, even for an empty collection or when no
/// chapter is on this device. Never enumerate other books to the client.
pub(super) fn roster(db: &Connection, uid: i64, id: i64, name: &str) -> Result<serde_json::Value> {
    let rows = ordered(db, uid, id)?;
    let key = crate::auth::digest(format!("/个人合集 {id}/{name}").as_bytes());
    Ok(serde_json::json!({"version":version(&rows),"total":rows.len(),"key":key}))
}

// Match the complete order used by set(), including hidden books and
// undownloaded titles. Send only the positions of requested copies.
// The public comic descriptors install a visibility-filtered temporary
// shared_locations view. Check availability against the original table
// here so a hidden issue retains its slot without exposing its identity.
pub(super) fn describe_conversions(
    db: &Connection,
    uid: i64,
    reply: &mut serde_json::Value,
) -> Result<()> {
    use serde_json::json;
    let invalid = || Error::bad("文件夹或本机文件目录不完整。");
    let items = reply["items"].as_array().ok_or_else(invalid)?;
    let indexes: std::collections::HashMap<String, usize> = items
        .iter()
        .enumerate()
        .filter(|(_, r)| r["kind"] == "books")
        .map(|(i, r)| Ok((r["id"].as_str().ok_or_else(invalid)?.to_owned(), i)))
        .collect::<Result<_>>()?;
    let mut q = db.prepare(FOLDER_ORDER)?;
    let mut slots = vec![Vec::new(); items.len()];
    let field = if reply["directory"].is_array() {
        "directory"
    } else {
        "groups"
    };
    for g in reply[field].as_array_mut().ok_or_else(invalid)? {
        if g["category"] != "folder" {
            continue;
        }
        let id = g["id"].as_i64().ok_or_else(invalid)?;
        let name = g["name"].as_str().ok_or_else(invalid)?;
        let mut rows = q.query([uid, id])?;
        let mut order = Positions::new();
        let mut blocked = if validate_title(name).is_err() {
            Some("name")
        } else {
            None
        };
        while let Some(r) = rows.next()? {
            let item: String = r.get(1)?;
            let n = order.len() as i64 + 1;
            if !r.get::<_, bool>(2)? {
                blocked.get_or_insert("format");
            } else if r.get::<_, bool>(3)? {
                blocked.get_or_insert("assigned");
            } else if let Some(index) = indexes.get(&item) {
                slots[*index].push((id, n));
            }
            order.push((item, n));
        }
        if order.len() < 2 {
            blocked.get_or_insert("few");
        }
        g["conversion"] = json!({"total":order.len(),"version":version(&order),"blocked":blocked,
            "key":crate::auth::digest(format!("/个人合集 {id}/{name}").as_bytes())});
    }
    for (r, s) in reply["items"]
        .as_array_mut()
        .ok_or_else(invalid)?
        .iter_mut()
        .zip(slots)
    {
        if !s.is_empty() {
            r["convertSlots"] = json!(s);
        }
    }
    reply["issueConversion"] = json!(true);
    Ok(())
}

pub(super) fn convert(
    db: &Connection,
    uid: i64,
    id: i64,
    enabled: bool,
    expected: &str,
) -> Result<()> {
    let stale = || Error::conflict("文件夹成员、类型或话序已变化，请重新核对。");
    if active(db, uid, id)? == enabled {
        return Err(stale());
    }
    if !enabled && version(&ordered(db, uid, id)?) != expected {
        return Err(stale());
    }
    set(db, uid, id, enabled)?;
    // A catalog rename can change the natural order without changing this
    // account's organizer revision. Reject it inside the same transaction.
    if enabled && version(&ordered(db, uid, id)?) != expected {
        return Err(stale());
    }
    Ok(())
}

pub(super) fn edit_roster(
    db: &Connection,
    uid: i64,
    id: i64,
    expected: &str,
    detach: Vec<(String, u32)>,
    append: Vec<String>,
) -> Result<()> {
    if !active(db, uid, id)? || (detach.is_empty() && append.is_empty()) {
        return Err(Error::bad("请选择手工漫画合集和分话。"));
    }
    let rows = ordered(db, uid, id)?;
    if version(&rows) != expected {
        return Err(Error::conflict("合集成员或话序已变化，请重新核对。"));
    }
    let book = |id| Item {
        kind: "books".to_owned(),
        id,
    };
    let mut removing = Vec::new();
    let mut available = db.prepare("SELECT 1 FROM shared_locations WHERE book=?")?;
    for (item, number) in detach {
        if number == 0
            || !available.exists([&item])?
            || rows.get(number as usize - 1) != Some(&(item.clone(), i64::from(number)))
        {
            return Err(Error::conflict("原分话或话号已变化，请重新核对。"));
        }
        removing.push(book(item));
    }
    let mut adding = Vec::new();
    let mut assigned = db.prepare("SELECT 1 FROM personal_issues WHERE owner=? AND item=?")?;
    for item in append {
        if assigned.exists(params![uid, item])? {
            return Err(Error::conflict("分话已属于手工合集，请同步后重新选择。"));
        }
        adding.push(book(item));
    }
    // Remove once and compact ALL slots (including hidden chapters) before
    // appending in the order chosen on the device. The caller owns the tx.
    if !removing.is_empty() {
        super::edit_files(db, uid, Some(id), false, &removing)?;
    }
    if !adding.is_empty() {
        super::edit_files(db, uid, Some(id), true, &adding)?;
    }
    Ok(())
}

pub(super) fn describe_order(
    db: &Connection,
    uid: i64,
    items: &mut [serde_json::Value],
) -> Result<()> {
    let mut query = db.prepare(
        "SELECT i.group_id,i.position FROM personal_issues i
         WHERE i.owner=? AND i.item=? AND EXISTS
          (SELECT 1 FROM shared_locations l WHERE l.book=i.item)",
    )?;
    let mut versions = std::collections::HashMap::new();
    for row in items {
        if row["kind"] != "books" {
            continue;
        }
        let Some((group, position)) = query
            .query_row(params![uid, row["id"].as_str()], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
            })
            .optional()?
        else {
            continue;
        };
        if let std::collections::hash_map::Entry::Vacant(entry) = versions.entry(group) {
            let rows = ordered(db, uid, group)?;
            entry.insert((version(&rows), rows.len()));
        }
        let (token, total) = &versions[&group];
        row["sequence"] =
            serde_json::json!({"group":group,"number":position,"total":total,"version":token});
    }
    Ok(())
}

pub(super) fn move_offline(
    db: &Connection,
    uid: i64,
    id: i64,
    expected: &str,
    moves: Vec<(String, u32, u32)>,
) -> Result<()> {
    if !active(db, uid, id)? || moves.is_empty() {
        return Err(Error::bad("请选择手工漫画合集和分话。"));
    }
    let rows = ordered(db, uid, id)?;
    if version(&rows) != expected {
        return Err(Error::conflict("漫画话序已变化，请同步后重新核对。"));
    }
    let mut available = db.prepare("SELECT 1 FROM shared_locations WHERE book=?")?;
    for (item, _, _) in &moves {
        if !available.exists([item])? {
            return Err(Error::conflict("分话已不可用，请重新同步。"));
        }
    }
    apply_order(
        db,
        uid,
        id,
        rows,
        moves
            .into_iter()
            .map(|(item, from, to)| (item, Some(from), to)),
    )
}

fn apply_order(
    db: &Connection,
    uid: i64,
    id: i64,
    mut rows: Positions,
    movement: impl Iterator<Item = (String, Option<u32>, u32)>,
) -> Result<()> {
    for (item, from, to) in movement {
        if to == 0 || to as usize > rows.len() {
            return Err(Error::bad("请输入合集内的有效话号。"));
        }
        let at = rows
            .iter()
            .position(|(key, _)| key == &item)
            .ok_or_else(|| Error::conflict("分话已变化，请刷新后重试。"))?;
        if from.is_some_and(|n| n as usize != at + 1) {
            return Err(Error::conflict("起始话号已变化，请重新同步。"));
        }
        let entry = rows.remove(at);
        rows.insert(to as usize - 1, entry);
    }
    let mut set = db
        .prepare("UPDATE personal_issues SET position=? WHERE owner=? AND group_id=? AND item=?")?;
    for (offset, (item, old)) in rows.iter().enumerate() {
        if *old != offset as i64 + 1 {
            set.execute(params![offset as i64 + 1, uid, id, item])?;
        }
    }
    Ok(())
}
