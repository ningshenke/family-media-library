use super::*;
use std::{
    collections::{BTreeSet, HashSet},
    path::PathBuf,
};

#[derive(Serialize, Deserialize)]
struct Member {
    file: String,
    hash: String,
    book: Option<String>,
}
type Roots = HashSet<PathBuf>;

pub(crate) fn scan_roots(db: &Connection, root: &Path) -> Result<(Roots, Roots)> {
    let mut separate = Roots::new();
    let mut pending = Roots::new();
    let mut stmt=db.prepare("SELECT path,0 FROM comic_managed_roots UNION ALL SELECT path,0 FROM shared_locations WHERE book LIKE 'dir-%' UNION ALL SELECT source,1 FROM comic_group_jobs WHERE state='pending' UNION ALL SELECT target,1 FROM comic_group_jobs WHERE state='pending' AND target<>''")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))? {
        let (path, active) = row?;
        let path = root.join(path);
        separate.insert(path.clone());
        if active {
            pending.insert(path);
        }
    }
    Ok((separate, pending))
}

pub(super) fn member_of(db: &Connection, path: &str) -> Result<bool> {
    let (parent, name) = split(path);
    let (grandparent, volume) = split(parent);
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM shared_locations l JOIN comic_pages p ON p.book=l.book
        WHERE l.book LIKE 'dir-%' AND ((l.path=?1 AND p.file=?2) OR (l.path=?3 AND p.file=?4)))",
        params![parent, name, grandparent, relative(volume, name)],
        |r| r.get(0),
    )?)
}
pub(super) fn check_pending(db: &Connection, path: &str) -> Result<()> {
    let occupied:bool=db.query_row("WITH paths(p) AS (SELECT source FROM comic_group_jobs WHERE state='pending'
        UNION ALL SELECT target FROM comic_group_jobs WHERE state='pending' AND target<>'')
        SELECT EXISTS(SELECT 1 FROM paths WHERE p=?1 OR substr(?1,1,length(p)+1)=p||'/' OR substr(p,1,length(?1)+1)=?1||'/')",[path],|r|r.get(0))?;
    if occupied {
        return Err(Error::conflict("目录漫画有待处理操作，请先完成或取消"));
    }
    Ok(())
}

fn tree(j: &Job, root: &Path, path: &str) -> Result<Option<Directory>> {
    let (parent, leaf) = j.file(root, path, false)?;
    if parent.free(&leaf)? {
        return Ok(None);
    }
    Ok(Some(Directory::existing(&parent.child("."), &leaf)?))
}
fn folder(dir: &Directory, member: &Member, create: bool) -> Result<Option<(Directory, String)>> {
    let (sub, name) = split(&member.file);
    if !sub.is_empty() {
        portable_name(sub)?;
        if dir.free(sub)? {
            if !create {
                return Ok(None);
            }
            fs::create_dir(dir.child(sub))?;
        }
    }
    portable_name(name)?;
    Ok(Some((
        Directory::existing(&dir.child("."), sub)?,
        name.into(),
    )))
}
fn location(root: &Directory, member: &Member) -> Result<(Directory, String)> {
    folder(root, member, false)?.ok_or_else(unavailable)
}

fn manifest(db: &Connection, root: &Path, j: &Job) -> Result<Vec<Member>> {
    let (separate, _) = scan_roots(db, root)?;
    let (id, book, _) =
        crate::comic::directory(root, &root.join(&j.source), &separate)?.ok_or_else(unavailable)?;
    if id != j.item {
        return Err(unavailable());
    }
    let dir = tree(j, root, &j.source)?.ok_or_else(unavailable)?;
    let mut members = Vec::new();
    for image in book.comic {
        let mut member = Member {
            file: image.file,
            hash: image.sha,
            book: None,
        };
        let (parent, name) = location(&dir, &member)?;
        let path = parent.child(&name);
        if image.entry.is_some() {
            member.hash = read_hash(&path)?.1;
            member.book = db
                .query_row(
                    "SELECT book FROM shared_locations WHERE path=?",
                    [relative(&j.source, &member.file)],
                    |r| r.get(0),
                )
                .optional()?;
            if member.book.as_ref().is_some_and(|id| id != &member.hash) {
                return Err(unavailable());
            }
        }
        members.push(member);
    }
    if members.is_empty() {
        return Err(unavailable());
    }
    Ok(members)
}

fn return_dir(db: &Connection, j: &Job) -> Result<bool> {
    if j.operation == "restore" && j.target == j.original {
        return Ok(true);
    }
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM comic_return_dirs WHERE book=? AND path=?)",
        params![j.item, j.target],
        |r| r.get(0),
    )?)
}
fn check_target(db: &Connection, root: &Path, j: &Job) -> Result<()> {
    if j.target == "上传" || j.target == j.source || j.target.starts_with(&(j.source.clone() + "/"))
    {
        return Err(Error::bad("请选择漫画目录以外的位置"));
    }
    check_pending(db, &j.target)?;
    let legacy: bool = db.query_row(
        "WITH paths(p) AS (SELECT source FROM original_jobs WHERE kind='books' AND state='pending'
            UNION ALL SELECT target FROM original_jobs WHERE kind='books' AND state='pending')
         SELECT EXISTS(SELECT 1 FROM paths WHERE p=?1 OR substr(p,1,length(?1)+1)=?1||'/'
            OR p=?2 OR substr(p,1,length(?2)+1)=?2||'/')",
        params![j.source, j.target],
        |r| r.get(0),
    )?;
    if legacy {
        return Err(Error::conflict("卷内有待处理的原件操作"));
    }
    let inside:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM shared_locations WHERE book LIKE 'dir-%' AND substr(?1,1,length(path)+1)=path||'/')",[&j.target],|r|r.get(0))?;
    if inside {
        return Err(Error::conflict("目标位于另一本目录漫画内，请另选目录"));
    }
    let (parent, name) = j.file(root, &j.target, j.operation == "trash")?;
    if !writable(&parent) {
        return Err(Error::conflict("目标目录只读"));
    }
    if !(parent.free(&name)? || return_dir(db, j)?) {
        return Err(Error::conflict("目标已有同名文件或目录"));
    }
    Ok(())
}

pub(super) fn start(db: &mut Connection, root: &Path, key: &str, j: &Job) -> Result<Json<Value>> {
    check_target(db, root, j)?;
    let files = manifest(db, root, j)?;
    let raw = serde_json::to_string(&files).map_err(Error::internal)?;
    db.execute("INSERT INTO comic_group_jobs(id,book,original,source,target,operation,state,files) VALUES(?,?,?,?,?,?,'pending',?)",
        params![j.id,j.item,j.original,j.source,j.target,j.operation,raw])?;
    execute(db, root, Some(key), j)
}

fn inventory(db: &Connection, j: &Job) -> Result<(Vec<Member>, bool)> {
    Ok(db.query_row(
        "SELECT files,published FROM comic_group_jobs WHERE id=?",
        [&j.id],
        |r| Ok((crate::metadata::decode(r.get(0)?)?, r.get(1)?)),
    )?)
}
fn marker(j: &Job) -> String {
    format!(".family-group-{}", j.id)
}

fn reserve(db: &Connection, root: &Path, j: &Job, files: &[Member]) -> Result<Directory> {
    let (parent, name) = j.file(root, &j.target, j.operation == "trash")?;
    let fresh = parent.free(&name)?;
    if fresh {
        fs::create_dir(parent.child(&name))?;
    }
    let dir = Directory::existing(&parent.child("."), &name)?;
    let mark = dir.child(&marker(j));
    if !crate::upload_io::absent(&mark)? {
        if !fs::symlink_metadata(mark)?.is_file() {
            return Err(unavailable());
        }
        return Ok(dir);
    }
    // An empty destination may have been created immediately before the process stopped.
    if !(fresh || return_dir(db, j)?) && fs::read_dir(dir.child("."))?.next().is_some() {
        return Err(Error::conflict("目标目录已被占用，请取消操作并另选位置"));
    }
    for m in files {
        if let Some((sub, name)) = folder(&dir, m, false)?
            && !sub.free(&name)?
        {
            return Err(Error::conflict("目标已有同名图页或分卷，请另选目录"));
        }
    }
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(mark)?
        .sync_all()?;
    Ok(dir)
}

fn stage(src: &Directory, dst: &Directory, m: &Member) -> Result<()> {
    let (from, name) = location(src, m)?;
    let from = from.child(&name);
    let (to, name) = folder(dst, m, true)?.ok_or_else(unavailable)?;
    let path = to.child(&name);
    if to.free(&name)?
        && let Err(error) = fs::hard_link(&from, &path)
    {
        if error.kind() == io::ErrorKind::AlreadyExists {
            return Err(unavailable());
        }
        let mut file = fs::OpenOptions::new();
        file.read(true);
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::fs::OpenOptionsExt;
            file.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let mut source = file.open(&from)?;
        let meta = source.metadata()?;
        if !meta.is_file() {
            return Err(unavailable());
        }
        let mut temporary = tempfile::NamedTempFile::new_in(to.child("."))?;
        io::copy(&mut source, &mut temporary)?;
        checked_file(temporary.path(), &m.hash)?;
        temporary.as_file().set_permissions(meta.permissions())?;
        temporary.as_file().set_modified(meta.modified()?)?;
        temporary.as_file().sync_all()?;
        temporary.persist_noclobber(&path).map_err(|e| e.error)?;
    }
    checked_file(&path, &m.hash)?;
    Ok(())
}

fn redirect(tx: &Connection, book: &str, source: &str, target: Option<String>) -> Result<()> {
    tx.execute(
        "DELETE FROM locations WHERE book=? AND path=?",
        params![book, source],
    )?;
    if let Some(target) = target {
        let existing: Option<String> = tx
            .query_row("SELECT book FROM locations WHERE path=?", [&target], |r| {
                r.get(0)
            })
            .optional()?;
        if existing.as_deref().is_some_and(|other| other != book) {
            return Err(unavailable());
        }
        tx.execute(
            "INSERT OR IGNORE INTO locations(path,book) VALUES(?,?)",
            params![target, book],
        )?;
    }
    Ok(())
}

fn publish(db: &mut Connection, j: &Job, files: &[Member]) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let visible = matches!(j.operation.as_str(), "move" | "restore");
    redirect(&tx, &j.item, &j.source, visible.then(|| j.target.clone()))?;
    for m in files {
        if let Some(id) = &m.book {
            redirect(
                &tx,
                id,
                &relative(&j.source, &m.file),
                visible.then(|| relative(&j.target, &m.file)),
            )?;
        }
    }
    tx.execute("DELETE FROM comic_managed_roots WHERE path=?", [&j.source])?;
    if visible {
        tx.execute(
            "INSERT OR IGNORE INTO comic_managed_roots VALUES(?)",
            [&j.target],
        )?;
    }
    tx.execute(
        "UPDATE comic_group_jobs SET published=1 WHERE id=?",
        [&j.id],
    )?;
    tx.commit()?;
    Ok(())
}
fn empty_only(path: &Path) -> Result<()> {
    match fs::remove_dir(path) {
        Ok(()) => Ok(()),
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::DirectoryNotEmpty | io::ErrorKind::NotFound
            ) =>
        {
            Ok(())
        }
        Err(e) => Err(e.into()),
    }
}
fn remaining(dir: &Directory, files: &[Member]) -> Result<bool> {
    for m in files {
        if let Some((sub, name)) = folder(dir, m, false)?
            && !sub.free(&name)?
        {
            return Ok(true);
        }
    }
    Ok(false)
}
fn trash_contents(dir: &Directory, files: &[Member]) -> Result<()> {
    let allowed: HashSet<_> = files.iter().map(|m| Path::new(&m.file)).collect();
    let parents: HashSet<_> = allowed.iter().filter_map(|p| p.parent()).collect();
    let base = dir.child(".");
    for entry in walkdir::WalkDir::new(&base)
        .min_depth(1)
        .follow_links(false)
    {
        let entry = entry.map_err(Error::internal)?;
        let path = entry.path().strip_prefix(&base).map_err(Error::internal)?;
        if !(entry.file_type().is_dir() && parents.contains(path)
            || entry.file_type().is_file() && allowed.contains(path))
        {
            return Err(Error::conflict(
                "回收目录中有清单以外的文件，请先核对回收目录",
            ));
        }
    }
    Ok(())
}
fn validate_files(dir: &Directory, files: &[Member], optional: bool) -> Result<()> {
    for m in files {
        if let Some((sub, name)) = folder(dir, m, false)?
            && !sub.free(&name)?
        {
            checked_file(&sub.child(&name), &m.hash)?;
        } else if !optional {
            return Err(unavailable());
        }
    }
    Ok(())
}
fn clean(root: &Path, j: &Job, path: &str, dir: &Directory, files: &[Member]) -> Result<()> {
    validate_files(dir, files, true)?;
    let mut folders = BTreeSet::new();
    for m in files {
        if let Some((sub, name)) = folder(dir, m, false)? {
            let path = sub.child(&name);
            if !sub.free(&name)? {
                let meta = checked_file(&path, &m.hash)?;
                if !same(&meta, &fs::symlink_metadata(&path)?)? {
                    return Err(unavailable());
                }
                fs::remove_file(path)?;
            }
        }
        let (parent, _) = split(&m.file);
        if !parent.is_empty() {
            folders.insert(parent);
        }
    }
    for folder in folders {
        empty_only(&dir.child(folder))?;
    }
    let (parent, name) = j.file(root, path, false)?;
    empty_only(&parent.child(&name))?;
    Ok(())
}
fn unmark(dir: &Directory, j: &Job) -> Result<()> {
    let name = marker(j);
    if !dir.free(&name)? {
        fs::remove_file(dir.child(&name))?;
    }
    Ok(())
}

pub(super) fn execute(
    db: &mut Connection,
    root: &Path,
    key: Option<&str>,
    j: &Job,
) -> Result<Json<Value>> {
    let (files, published) = inventory(db, j)?;
    if let Some(key) = key {
        user(db, key)?.require_admin()?;
    }
    // Startup can finalize an already completed transfer, but never initiates removal.
    if key.is_none() && !published {
        return Ok(Json(json!({"pending":true})));
    }
    let src = tree(j, root, &j.source)?;
    if matches!(j.operation.as_str(), "restore" | "purge")
        && let Some(src) = &src
    {
        trash_contents(src, &files)?;
    }
    let dst = if j.operation == "purge" {
        None
    } else if published {
        Some(tree(j, root, &j.target)?.ok_or_else(unavailable)?)
    } else {
        let from = src.as_ref().ok_or_else(unavailable)?;
        validate_files(from, &files, false)?;
        let dest = reserve(db, root, j, &files)?;
        for m in &files {
            stage(from, &dest, m)?;
        }
        let (separate, _) = scan_roots(db, root)?;
        let candidate = crate::comic::directory(root, &root.join(&j.target), &separate)?
            .ok_or_else(unavailable)?;
        if candidate.0 != j.item {
            return Err(Error::conflict(
                "目标目录中的图页组合已变化，原件仍在源目录",
            ));
        }
        Some(dest)
    };
    if let Some(dst) = &dst {
        validate_files(dst, &files, false)?;
    }
    if !published {
        validate_files(src.as_ref().ok_or_else(unavailable)?, &files, false)?;
        publish(db, j, &files)?;
    }
    if let Some(src) = src {
        if key.is_none() {
            if remaining(&src, &files)? {
                return Ok(Json(json!({"pending":true})));
            }
        } else {
            clean(root, j, &j.source, &src, &files)?;
        }
    }
    let remember_source =
        matches!(j.operation.as_str(), "move" | "trash") && tree(j, root, &j.source)?.is_some();
    if let Some(dst) = dst {
        unmark(&dst, j)?;
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if remember_source {
        tx.execute(
            "INSERT OR IGNORE INTO comic_return_dirs VALUES(?,?)",
            params![j.item, j.source],
        )?;
    }
    tx.execute(
        "DELETE FROM comic_return_dirs WHERE book=? AND path=?",
        params![j.item, j.target],
    )?;
    if j.operation == "trash" {
        tx.execute(
            "UPDATE comic_group_jobs SET state='trashed',published=0 WHERE id=?",
            [&j.id],
        )?;
    } else {
        tx.execute("DELETE FROM comic_group_jobs WHERE id=?", [&j.id])?;
    }
    tx.commit()?;
    Ok(Json(json!({"id":j.id,"operation":j.operation})))
}

pub(super) fn act(
    db: &mut Connection,
    root: &Path,
    key: &str,
    mut j: Job,
    cmd: Command,
) -> Result<Json<Value>> {
    let stash = trash_name(Kind::Books, &j.original, &j.id);
    if j.state == "trashed" && matches!(cmd.operation.as_str(), "restore" | "purge") {
        j.source = stash.clone();
        j.target = if cmd.operation == "purge" {
            String::new()
        } else {
            cmd.directory
                .map(|d| relative(&d, name_for(&j.original)))
                .unwrap_or_else(|| j.original.clone())
        };
        j.operation = cmd.operation;
        if j.operation == "restore" {
            check_target(db, root, &j)?;
        }
        j.state = "pending".into();
        db.execute("UPDATE comic_group_jobs SET state='pending',published=0,operation=?,source=?,target=? WHERE id=?",
            params![j.operation,j.source,j.target,j.id])?;
    } else if j.state == "pending" && cmd.operation == "cancel" {
        let (files, published) = inventory(db, &j)?;
        if published {
            return Err(Error::conflict("新位置已生效，请继续完成整理"));
        }
        if !j.target.is_empty()
            && let Some(dst) = tree(&j, root, &j.target)?
            && !dst.free(&marker(&j))?
        {
            validate_files(
                &tree(&j, root, &j.source)?.ok_or_else(unavailable)?,
                &files,
                false,
            )?;
            validate_files(&dst, &files, true)?;
            clean(root, &j, &j.target, &dst, &files)?;
            unmark(&dst, &j)?;
            if !return_dir(db, &j)? {
                let (parent, name) = j.file(root, &j.target, false)?;
                empty_only(&parent.child(&name))?;
            }
        }
        if matches!(j.operation.as_str(), "restore" | "purge") {
            db.execute("UPDATE comic_group_jobs SET state='trashed',operation='trash',source=original,target=? WHERE id=?",params![stash,j.id])?;
        } else {
            db.execute("DELETE FROM comic_group_jobs WHERE id=?", [&j.id])?;
        }
        return Ok(Json(json!({"cancelled":true})));
    } else if j.state != "pending" || cmd.operation != "retry" {
        return Err(Error::conflict("操作状态已变化，请刷新"));
    }
    execute(db, root, Some(key), &j)
}
