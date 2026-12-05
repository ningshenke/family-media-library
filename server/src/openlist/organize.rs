use super::*;
use crate::{comic::natural, episode_names};
use std::{cmp::Ordering, collections::BTreeMap};

struct Work {
    kind: &'static str,
    title: String,
    folder: String,
    items: Vec<Part>,
}
struct Part {
    file: String,
    path: String,
    audio_order: (u16, u32),
    season: Option<u16>,
    episode: Option<u16>,
}
pub(super) type Groups = std::collections::HashMap<String, Group>;
#[derive(Clone)]
pub(super) struct Group {
    pub(super) key: String,
    pub(super) kind: &'static str,
    pub(super) title: String,
    pub(super) folder: String,
    pub(super) season: Option<u16>,
    episode: Option<u16>,
}

fn parent(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}
fn disc(dir: &str) -> Option<u16> {
    let lower = dir.trim().to_ascii_lowercase();
    ["disc", "disk", "cd"].iter().find_map(|prefix| {
        let digits = lower
            .strip_prefix(prefix)?
            .trim_start_matches([' ', '_', '-', '.']);
        (digits.len() <= 3)
            .then(|| digits.parse::<u16>().ok())
            .flatten()
    })
}
fn track_number(name: &str) -> u32 {
    if let Some(tail) = name.strip_prefix('第')
        && let Some((i, _)) = tail
            .char_indices()
            .find(|(_, c)| "集章节節回话話".contains(*c))
        && i > 0
        && let Some(number) = episode_names::number(&tail[..i])
    {
        return number.into();
    }
    let digits = name.bytes().take_while(u8::is_ascii_digit).count();
    name[..digits].parse().unwrap_or(u32::MAX)
}
fn key(library: &str, kind: &str, folder: &str, title: &str) -> String {
    auth::digest(&serde_json::to_vec(&(library, kind, folder, title)).expect("serialize strings"))
}

pub(super) fn series(library: &str, folder: &str, title: &str, season: u16, episode: u16) -> Group {
    Group {
        key: key(library, "series", folder, title),
        kind: "series",
        title: title.into(),
        folder: folder.into(),
        season: Some(season),
        episode: Some(episode),
    }
}

pub(super) fn group(path: &str, mime: &str, library: &str, root: &str) -> Group {
    let (dir, name) = parent(path);
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    let (outer, leaf) = parent(dir);
    if mime.starts_with("audio/") {
        let folder = if disc(leaf).is_some() { outer } else { dir };
        let (_, label) = parent(folder);
        let single = dir.is_empty() && name.to_ascii_lowercase().ends_with(".m4b");
        let title = if single {
            stem
        } else if label.is_empty() {
            "根目录音频"
        } else {
            label
        };
        let spoken = name.to_ascii_lowercase().ends_with(".m4b")
            || root
                .split('/')
                .chain(dir.split('/'))
                .any(|p| p.contains("有声书") || p.eq_ignore_ascii_case("audiobooks"));
        return Group {
            key: key(library, "audio", folder, if single { name } else { "" }),
            kind: if spoken { "audiobook" } else { "album" },
            title: title.into(),
            folder: folder.into(),
            season: None,
            episode: None,
        };
    }
    let season_dir =
        episode_names::season_folder(if dir.is_empty() { parent(root).1 } else { leaf });
    if let Some(ep) = episode_names::episode(stem, season_dir) {
        let folder = if season_dir.is_some() { outer } else { dir };
        let folder_title = parent(folder).1;
        let title = if !ep.prefix.is_empty() {
            ep.prefix
        } else if folder_title.is_empty() && season_dir.is_some() {
            "本目录剧集"
        } else {
            folder_title
        };
        if !title.is_empty() {
            return series(library, folder, title, ep.season, ep.episode);
        }
    }
    film(library, path, dir, stem)
}
pub(super) fn film(library: &str, path: &str, dir: &str, stem: &str) -> Group {
    Group {
        key: key(library, "film", path, ""),
        kind: "film",
        title: stem.into(),
        folder: dir.into(),
        season: None,
        episode: None,
    }
}
pub(super) fn prior_video(db: &Connection, library: &str, file: &str) -> Result<Option<Group>> {
    Ok(db
        .prepare_cached(
            "SELECT w.id,w.kind,w.title,w.folder,i.season,i.episode
        FROM nas_work_items i JOIN nas_works w ON w.id=i.work
        WHERE w.library=? AND i.file=? AND w.kind IN('film','series')",
        )?
        .query_row(params![library, file], |r| {
            Ok(Group {
                key: r.get(0)?,
                kind: if r.get::<_, String>(1)? == "film" {
                    "film"
                } else {
                    "series"
                },
                title: r.get(2)?,
                folder: r.get(3)?,
                season: r.get(4)?,
                episode: r.get(5)?,
            })
        })
        .optional()?)
}
fn compare(a: &Part, b: &Part) -> Ordering {
    (a.season, a.episode)
        .cmp(&(b.season, b.episode))
        .then_with(|| a.audio_order.cmp(&b.audio_order))
        .then_with(|| natural(&a.path, &b.path))
        .then_with(|| a.path.cmp(&b.path))
        .then_with(|| a.file.cmp(&b.file))
}
pub(super) fn rebuild(db: &Connection, library: &str, overrides: &Groups) -> Result<()> {
    let root: String = db.query_row(
        "SELECT root FROM nas_libraries WHERE id=?",
        [library],
        |r| r.get(0),
    )?;
    let prefix = format!("{}/", root.trim_end_matches('/'));
    let mut groups: BTreeMap<String, Work> = BTreeMap::new();
    {
        let mut q =
            db.prepare("SELECT id,path,mime FROM nas_files WHERE library=? AND available")?;
        let mut rows = q.query([library])?;
        while let Some(row) = rows.next()? {
            let path: String = row.get(1)?;
            let path = path
                .strip_prefix(&prefix)
                .ok_or_else(|| Error::bad("已入库的文件超出配置目录"))?;
            let mime: String = row.get(2)?;
            let file: String = row.get(0)?;
            let g = overrides
                .get(&file)
                .cloned()
                .unwrap_or_else(|| group(path, &mime, library, &root));
            let (folder, name) = parent(path);
            let audio_order = if mime.starts_with("audio/") {
                (disc(parent(folder).1).unwrap_or(1), track_number(name))
            } else {
                (0, 0)
            };
            let work = groups.entry(g.key).or_insert_with(|| Work {
                kind: g.kind,
                title: g.title,
                folder: g.folder,
                items: Vec::new(),
            });
            if g.kind == "audiobook" {
                work.kind = "audiobook"
            }
            work.items.push(Part {
                file,
                audio_order,
                path: path.into(),
                season: g.season,
                episode: g.episode,
            });
        }
    }
    // Keep the old file memberships until the replacement index is complete.
    // Each member's favorites follow superseded works within this library only.
    db.execute_batch("CREATE TEMP TABLE nas_previous_members(file TEXT PRIMARY KEY,work TEXT NOT NULL) WITHOUT ROWID")?;
    db.execute("INSERT INTO temp.nas_previous_members SELECT i.file,i.work FROM nas_work_items i
        JOIN nas_works w ON w.id=i.work WHERE w.library=? AND EXISTS(SELECT 1 FROM nas_work_favorites v WHERE v.work=i.work)",[library])?;
    db.execute(
        "DELETE FROM nas_work_items WHERE work IN(SELECT id FROM nas_works WHERE library=?)",
        [library],
    )?;
    let mut save=db.prepare("INSERT INTO nas_works(id,library,kind,title,folder) VALUES(?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET title=excluded.title,kind=excluded.kind,folder=excluded.folder")?;
    let mut add = db.prepare(
        "INSERT INTO nas_work_items(file,work,ordinal,season,episode) VALUES(?,?,?,?,?)",
    )?;
    for (id, mut work) in groups {
        work.items.sort_by(compare);
        save.execute(params![id, library, work.kind, work.title, work.folder])?;
        for (n, item) in work.items.into_iter().enumerate() {
            add.execute(params![item.file, id, n as i64, item.season, item.episode])?;
        }
    }
    db.execute_batch("CREATE TEMP TABLE nas_favorite_moves AS
        SELECT DISTINCT v.user_id,old.work AS prior,i.work AS target FROM temp.nas_previous_members old
        JOIN nas_work_items i ON i.file=old.file JOIN nas_work_favorites v ON v.work=old.work
        WHERE old.work<>i.work AND NOT EXISTS(SELECT 1 FROM nas_work_items x WHERE x.work=old.work);
        INSERT OR IGNORE INTO nas_work_favorites(user_id,work) SELECT user_id,target FROM temp.nas_favorite_moves;
        DELETE FROM nas_work_favorites WHERE (user_id,work) IN(SELECT user_id,prior FROM temp.nas_favorite_moves);
        DROP TABLE temp.nas_favorite_moves; DROP TABLE temp.nas_previous_members;")?;
    Ok(())
}
pub(crate) fn migrate(db: &Connection) -> Result<()> {
    let mut q = db.prepare("SELECT id FROM nas_libraries ORDER BY id")?;
    for library in q.query_map([], |r| r.get::<_, String>(0))? {
        rebuild(db, &library?, &Groups::new())?;
    }
    Ok(())
}
