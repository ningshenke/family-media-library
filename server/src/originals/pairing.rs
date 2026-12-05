pub mod disk;

use super::*;

#[derive(Deserialize)]
pub struct Pair {
    id: String,
    path: String,
    target: String,
    replace: Option<Replacement>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Replacement {
    id: String,
    revision: i64,
    source_revision: i64,
}

#[derive(Deserialize)]
pub struct Search {
    id: String,
    path: String,
    #[serde(default)]
    after: String,
}

struct Audio {
    path: String,
    digest: String,
    available: bool,
    revision: i64,
    relinquished: bool,
}

fn audio(db: &Connection, kind: Kind, id: &str) -> Result<Audio> {
    db.query_row(
        "SELECT c.path,c.digest,c.available,coalesce(d.revision,0),d.chosen IS 0
        FROM audio_chapters c LEFT JOIN audio_pair_decisions d ON d.chapter=c.id
        WHERE c.id=? AND c.is_music=?",
        params![id, kind == Kind::Music],
        |r| {
            Ok(Audio {
                path: r.get(0)?,
                digest: r.get(1)?,
                available: r.get(2)?,
                revision: r.get(3)?,
                relinquished: r.get(4)?,
            })
        },
    )
    .optional()?
    .ok_or_else(unavailable)
}

pub async fn candidates(
    State(s): State<Store>,
    ApiPath(kind): ApiPath<Kind>,
    h: HeaderMap,
    Query(query): Query<Search>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction()?;
        user(&tx, &key)?.require_admin()?;
        if !kind.audio() {
            return Err(Error::bad("请选择音乐或有声书原件"));
        }
        let source = audio(&tx, kind, &query.id)?;
        if source.available || source.path != query.path {
            return Err(unavailable());
        }
        let extension = Path::new(&source.path)
            .extension()
            .and_then(|e| e.to_str())
            .ok_or_else(unavailable)?;
        let suffix = format!(".{}", extension.to_ascii_lowercase());
        let mut stmt = tx.prepare(
            "SELECT c.id,c.path,t.title,b.title,coalesce(d.revision,0)
             FROM audio_chapters c JOIN audio_display t ON t.id=c.id
             JOIN audio_books b ON b.id=c.book LEFT JOIN audio_pair_decisions d ON d.chapter=c.id
             WHERE c.available AND c.is_music=?1 AND c.digest=?2 AND c.path>?3
             AND lower(substr(c.path,-length(?4)))=?4 ORDER BY c.path LIMIT 31",
        )?;
        let rows = stmt.query_map(
            params![kind == Kind::Music, source.digest, query.after, suffix],
            |r| {
                Ok(json!({
                    "id": r.get::<_,String>(0)?,
                    "path": r.get::<_,String>(1)?,
                    "title": r.get::<_,String>(2)?,
                    "collection": r.get::<_,String>(3)?,
                    "revision": r.get::<_,i64>(4)?,
                }))
            },
        )?;
        let mut items = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let more = items.len() > 30;
        items.truncate(30);
        Ok(Json(json!({
            "sourceRevision": source.revision,
            "items": items,
            "more": more,
        })))
    })
    .await
}

fn decision(db: &Connection, id: &str, chosen: bool) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO audio_pair_decisions(chapter,chosen) VALUES(?,?)",
        params![id, chosen],
    )?;
    Ok(())
}

// Keep the displaced row, album, and every member's records. Its last indexed
// path remains visible for reversing the decision, even on read-only mounts.
fn claim(db: &Connection, kind: Kind, input: &Pair, owner: &str, hash: &str) -> Result<()> {
    let confirmed = input
        .replace
        .as_ref()
        .filter(|c| c.id == owner && kind.audio())
        .ok_or_else(|| Error::conflict("该位置已有其他条目 ID，请先查找相同原件并核对两个条目"))?;
    let prior = audio(db, kind, &input.id)?;
    let current = audio(db, kind, owner)?;
    if prior.available
        || !current.available
        || prior.path != input.path
        || current.path != input.target
        || prior.revision != confirmed.source_revision
        || current.revision != confirmed.revision
        || current.digest != hash
    {
        return Err(Error::conflict("配对记录已变化，请重新查找相同原件"));
    }
    let pending: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM original_jobs WHERE kind=? AND item=?)",
        params![kind.key(), owner],
        |r| r.get(0),
    )?;
    if pending {
        return Err(Error::conflict("此候选原件有待处理的文件操作"));
    }
    db.execute("UPDATE audio_chapters SET available=0 WHERE id=?", [owner])?;
    decision(db, owner, false)?;
    decision(db, &input.id, true)
}

fn content_id(db: &Connection, kind: Kind, id: &str, path: &str) -> Result<String> {
    let sql = match kind {
        Kind::Videos => {
            "SELECT video FROM video_files WHERE video=?1 AND path=?2
            UNION SELECT video FROM video_last_paths WHERE video=?1 AND path=?2 AND NOT EXISTS
            (SELECT 1 FROM video_files WHERE video=?1)"
        }
        Kind::Books if !id.starts_with("dir-") => {
            "SELECT book FROM shared_locations WHERE book=?1 AND path=?2"
        }
        _ => return Err(Error::bad("请选择单文件原件")),
    };
    db.query_row(sql, params![id, path], |row| row.get(0))
        .optional()?
        .ok_or_else(unavailable)
}

pub(super) fn same_extension(old: &str, new: &str) -> Result<()> {
    let ext = |name: &str| {
        Path::new(name)
            .extension()
            .and_then(|s| s.to_str())
            .map(str::to_ascii_lowercase)
    };
    if ext(old).is_none() || ext(old) != ext(new) {
        return Err(Error::bad("请保留原文件的扩展名"));
    }
    Ok(())
}

pub async fn pair(
    State(store): State<Store>,
    ApiPath(kind): ApiPath<Kind>,
    h: HeaderMap,
    Json(input): Json<Pair>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let paths = store.clone();
    store
        .work(move |db| {
            user(db, &key)?.require_admin()?;
            let _guard = kind.lock(&paths)?;
            let root = kind.root(&paths)?;
            let (folder, name) = split(&input.target);
            portable_name(name)?;
            if input.target != relative(folder, name) {
                return Err(Error::bad("请填写库内相对路径"));
            }
            let dir = directory(root, kind, folder)?;
            let target = dir.child(name);
            if kind == Kind::Books {
                if input.id.starts_with("dir-") {
                    return Err(Error::bad("目录漫画请整组移动或重新扫描"));
                }
                for path in [&input.path, &input.target] {
                    group::check_pending(db, path)?;
                    if group::member_of(db, path)? {
                        return Err(Error::conflict("目录漫画请通过整组入口整理"));
                    }
                }
            }
            let source = if kind.audio() {Some(audio(db,kind,&input.id)?)} else {None};
            let already_applied=source.as_ref().is_some_and(|a| input.replace.is_some() && a.available && a.path==input.target);
            let hash:String=if let Some(a)=&source {
                if a.path!=input.path && !already_applied {return Err(unavailable());}
                a.digest.clone()
            } else {
                if input.replace.is_some(){return Err(Error::bad("只有音频条目支持此操作"));}
                content_id(db,kind,&input.id,&input.path)?
            };
            same_extension(name_for(&input.path), name)?;
            if hash.len() != 64 {
                return Err(unavailable());
            }
            let meta = checked_file(&target, &hash).map_err(|_| {
                Error::conflict("新位置的文件不可读或内容与原件不符，请核对路径和版本")
            })?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            let occupied: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM original_jobs WHERE kind=?1
            AND ((kind IN ('music','audiobooks') AND item=?2) OR original=?3 OR source=?3 OR target=?3 OR original=?4 OR source=?4 OR target=?4))",
                params![kind.key(), input.id, input.target, input.path],
                |r| r.get(0),
            )?;
            if occupied {
                return Err(Error::conflict(
                    "此原件有回收记录或待处理操作，请先在回收站核对",
                ));
            }
            let owner: Option<String> = tx
                .query_row(
                    &format!("SELECT item FROM ({}) WHERE path=?", kind.catalog()),
                    [&input.target],
                    |r| r.get(0),
                )
                .optional()?;
            let verified=(input.path==input.target || already_applied) && owner.as_deref()==Some(input.id.as_str());
            let relinquished=source.as_ref().is_some_and(|a|a.relinquished && !a.available);
            if !verified && !relinquished && input.path!=input.target && !crate::upload_io::absent(&root.join(&input.path))?{
                return Err(Error::conflict("原路径仍有文件，请先扫描核对副本或换版"));
            }
            if let Some(other)=owner.as_deref().filter(|id|*id!=input.id) {
                claim(&tx,kind,&input,other,&hash)?;
            } else if input.replace.is_some() && !verified {
                return Err(Error::conflict("候选原件的条目 ID 已变化，请重新查找"));
            } else if relinquished {
                decision(&tx,&input.id,true)?;
            }
            let current = directory(root, kind, folder)?;
            if !same(&meta, &fs::symlink_metadata(current.child(name))?)? {
                return Err(unavailable());
            }
            if !verified {
                update_location(
                    &tx,
                    kind,
                    &input.id,
                    &input.path,
                    &input.path,
                    Some(&input.target),
                    &meta,
                )?;
            } else if kind == Kind::Videos || kind.audio() {
                // A copy restored to the same path may only have a new modification time.
                let sql = if kind == Kind::Videos {
                    "UPDATE video_files SET mtime_ns=?1 WHERE path=?2 AND video=?3 AND mtime_ns<>?1"
                } else {
                    "UPDATE audio_chapters SET mtime_ns=?1 WHERE path=?2 AND id=?3 AND mtime_ns<>?1"
                };
                tx.execute(sql, params![modified_ns(&meta)?, input.target, input.id])?;
            }
            tx.commit()?;
            Ok(Json(
                json!({"id":input.id, "path":input.target,"sha256":hash}),
            ))
        })
        .await
}
