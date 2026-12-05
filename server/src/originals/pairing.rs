use super::*;

#[derive(Deserialize)]
pub struct Pair {
    id: String,
    path: String,
    target: String,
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
            let lookup = if kind.audio() {
                "SELECT digest FROM audio_chapters WHERE is_music=?3 AND id=?1 AND path=?2"
                    .to_owned()
            } else if kind == Kind::Videos {
                "SELECT video FROM video_files WHERE video=?1 AND path=?2
             UNION SELECT video FROM video_last_paths WHERE video=?1 AND path=?2 AND NOT EXISTS
             (SELECT 1 FROM video_files WHERE video=?1)"
                    .to_owned()
            } else {
                "SELECT book FROM shared_locations WHERE book=?1 AND path=?2".to_owned()
            };
            let mut query = db.prepare(&lookup)?;
            let values: &[&dyn rusqlite::ToSql] = if kind.audio() {
                &[&input.id, &input.path, &(kind == Kind::Music)]
            } else {
                &[&input.id, &input.path]
            };
            let hash: String = query
                .query_row(values, |r| r.get(0))
                .optional()?
                .ok_or_else(unavailable)?;
            drop(query);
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
            if owner.as_deref().is_some_and(|id| id != input.id) {
                return Err(Error::conflict(
                    "该位置已有其他条目 ID，请核对两份原件，已有记录已保留",
                ));
            }
            let verified = input.path == input.target && owner.is_some();
            if input.path != input.target && !crate::upload_io::absent(&root.join(&input.path))? {
                return Err(Error::conflict("原路径仍有文件，请先扫描核对副本或换版"));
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
