use super::*;
use futures_util::{StreamExt, stream};
use std::collections::{HashMap, HashSet};
use tokio::time::{Duration, Instant, timeout_at};

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
enum Scope {
    Movie,
    Series,
    Season,
}

impl Scope {
    fn named(name: &str) -> Option<Self> {
        match name.to_ascii_lowercase().as_str() {
            "movie.nfo" => Some(Self::Movie),
            "tvshow.nfo" => Some(Self::Series),
            "season.nfo" => Some(Self::Season),
            _ => None,
        }
    }
    fn kind(self) -> &'static str {
        match self {
            Self::Movie => "movie",
            Self::Series => "tvshow",
            Self::Season => "season",
        }
    }
}

pub(super) struct Entry {
    asset: File,
    scope: Scope,
    work: String,
    season: Option<u16>,
    files: Vec<String>,
    fresh: Option<String>,
}

// Match the same directories and work IDs used by the season selector. A folder
// holding different works (or seasons for season.nfo) has no single owner.
pub(super) fn plan(c: &Config, files: &[File], assets: &[File]) -> Vec<Entry> {
    let root = format!("{}/", c.root.trim_end_matches('/'));
    let mut declarations = HashMap::new();
    let mut specific = HashSet::new();
    for a in assets.iter().filter(|a| a.mime == "NFO") {
        let Some(path) = a.path.strip_prefix(&root) else {
            continue;
        };
        let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
        if let Some(scope) = Scope::named(name) {
            declarations
                .entry((dir, scope))
                .and_modify(|v| *v = None)
                .or_insert(Some(a));
        } else if let Some((stem, _)) = name.rsplit_once('.') {
            specific.insert((dir, stem.to_lowercase()));
        }
    }
    if declarations.is_empty() {
        return Vec::new();
    }
    let mut entries = HashMap::<&str, Entry>::new();
    let mut conflicts = HashSet::new();
    let mut videos_per_folder = HashMap::new();
    for f in files.iter().filter(|f| f.mime.starts_with("video/")) {
        let Some(path) = f.path.strip_prefix(&root) else {
            continue;
        };
        let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
        *videos_per_folder.entry(dir).or_insert(0usize) += 1;
        let g = organize::group(path, &f.mime, &c.id, &c.root);
        let scopes: &[(Scope, &str)] = match g.kind {
            "series" => &[(Scope::Series, g.folder.as_str()), (Scope::Season, dir)],
            "film" => &[(Scope::Movie, dir)],
            _ => continue,
        };
        for &(scope, folder) in scopes {
            let Some(Some(a)) = declarations.get(&(folder, scope)) else {
                continue;
            };
            if scope == Scope::Movie
                && specific.contains(&(dir, name.rsplit_once('.').unwrap().0.to_lowercase()))
            {
                continue;
            }
            let season = if scope == Scope::Season {
                g.season
            } else {
                None
            };
            let entry = entries.entry(&a.id).or_insert_with(|| Entry {
                asset: (*a).clone(),
                scope,
                work: g.key.clone(),
                season,
                files: Vec::new(),
                fresh: None,
            });
            if entry.work != g.key || entry.season != season {
                conflicts.insert(a.id.as_str());
            }
            entry.files.push(f.id.clone());
        }
    }
    entries
        .into_values()
        .filter(|e| {
            if conflicts.contains(e.asset.id.as_str()) {
                return false;
            }
            if e.scope != Scope::Movie {
                return true;
            }
            let path = e.asset.path.strip_prefix(&root).unwrap();
            let dir = path.rsplit_once('/').map_or("", |(d, _)| d);
            videos_per_folder.get(dir) == Some(&1)
        })
        .collect()
}

// Only newly discovered versions require a remote read. Keep the listing useful
// when metadata is malformed or slow. Later scans can fill the remaining entries.
pub(super) async fn load(s: &Store, c: &Config, entries: &mut [Entry]) -> Result<()> {
    if entries.is_empty() {
        return Ok(());
    }
    let library = c.id.clone();
    let cached = s
        .work(move |db| {
            let mut q = db
                .prepare("SELECT id FROM nas_sidecar_files WHERE library=? AND info IS NOT NULL")?;
            Ok(q.query_map([library], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<HashSet<_>>>()?)
        })
        .await?;
    let list = &*entries;
    let mut pending =
        stream::iter((0..list.len()).filter(|&i| !cached.contains(&list[i].asset.id)))
            .map(|i| async move {
                (
                    i,
                    sidecars::fetch(s, c, &list[i].asset)
                        .await
                        .ok()
                        .map(|doc| doc.to_string()),
                )
            })
            .buffer_unordered(4);
    let deadline = Instant::now() + Duration::from_secs(90);
    let mut updates = Vec::new();
    let mut bytes = 0;
    while let Ok(Some((i, doc))) = timeout_at(deadline, pending.next()).await {
        if let Some(doc) = doc {
            bytes += doc.len();
            updates.push((i, doc));
            if bytes >= 24 * 1024 * 1024 {
                break;
            }
        }
    }
    drop(pending);
    for (i, doc) in updates {
        entries[i].fresh = Some(doc);
    }
    Ok(())
}

pub(super) fn apply(db: &Connection, library: &str, entries: Vec<Entry>) -> Result<usize> {
    let mut unread = 0;
    let mut save=db.prepare("INSERT INTO nas_sidecar_files(id,library,path,name,format,size,modified,info)
        VALUES(?,?,?,?,'NFO',?,?,?) ON CONFLICT(id) DO UPDATE SET info=coalesce(excluded.info,info)")?;
    let mut get = db.prepare(
        "SELECT json_extract(info,'$.info.kind'),json_extract(info,'$.info.title'),
        json_extract(info,'$.info.season') FROM nas_sidecar_files WHERE id=?",
    )?;
    let mut link =
        db.prepare("INSERT OR IGNORE INTO nas_sidecar_links(file,sidecar) VALUES(?,?)")?;
    let mut rename = db.prepare("UPDATE nas_works SET title=? WHERE library=? AND id=?")?;
    for e in entries {
        let a = e.asset;
        save.execute(params![
            a.id, library, a.path, a.name, a.size, a.modified, e.fresh
        ])?;
        let (kind, title, number): (Option<String>, Option<String>, Option<u16>) =
            get.query_row([&a.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        if kind.as_deref() != Some(e.scope.kind())
            || (e.scope == Scope::Season && number.is_some() && e.season != number)
        {
            unread += 1;
            continue;
        }
        for f in e.files {
            link.execute(params![f, a.id])?;
        }
        if e.scope != Scope::Season
            && let Some(title) = title
        {
            rename.execute(params![title, library, e.work])?;
        }
    }
    let associations: i64 = db.query_row(
        "SELECT count(*) FROM nas_sidecar_links j JOIN nas_sidecar_files a ON a.id=j.sidecar WHERE a.library=?",
        [library], |row|row.get(0),
    )?;
    if associations > 200_000 {
        return Err(Error::bad("旁车文件关联过多，请缩小扫描目录"));
    }
    db.execute("DELETE FROM nas_sidecar_files WHERE library=? AND NOT EXISTS (SELECT 1 FROM nas_sidecar_links WHERE sidecar=nas_sidecar_files.id)",[library])?;
    Ok(unread)
}

pub(super) fn detail(db: &Connection, work: &str, season: Option<u16>) -> Result<Value> {
    // Deduplicate file links before reading or parsing the shared plot for a whole season.
    let mut q = db.prepare("WITH docs AS (
        SELECT DISTINCT a.id, lower(a.name) AS name, w.kind,
               CASE WHEN lower(a.name)='season.nfo' THEN i.season END AS season
        FROM nas_work_items i JOIN nas_works w ON w.id=i.work
        JOIN nas_sidecar_links l ON l.file=i.file JOIN nas_sidecar_files a ON a.id=l.sidecar
        WHERE i.work=? AND lower(a.name) IN ('movie.nfo','tvshow.nfo','season.nfo')
        ) SELECT d.id,d.season,a.info FROM docs d JOIN nas_sidecar_files a ON a.id=d.id
        WHERE a.info IS NOT NULL AND
          ((d.kind='film' AND d.name='movie.nfo' AND json_extract(a.info,'$.info.kind')='movie') OR
           (d.kind='series' AND d.name='tvshow.nfo' AND json_extract(a.info,'$.info.kind')='tvshow') OR
           (d.kind='series' AND d.name='season.nfo' AND json_extract(a.info,'$.info.kind')='season' AND
            coalesce(json_extract(a.info,'$.info.season'),d.season)=d.season))
        ORDER BY d.id")?;
    let mut rows = q.query([work])?;
    let mut summary = None;
    let mut seasons = HashMap::new();
    while let Some(row) = rows.next()? {
        let number: Option<u16> = row.get(1)?;
        let mut data: Value =
            serde_json::from_str(&row.get::<_, String>(2)?).map_err(Error::internal)?;
        let info = data["info"].take();
        match (info["kind"].as_str(), number) {
            (Some("tvshow" | "movie"), None) => summary = Some(info),
            (Some("season"), Some(n)) => {
                seasons
                    .entry(n)
                    .and_modify(|value| *value = None)
                    .or_insert(Some(info));
            }
            _ => {}
        }
    }
    let names: HashMap<_, _> = seasons
        .iter()
        .filter_map(|(n, v)| Some((n, v.as_ref()?["title"].as_str()?)))
        .collect();
    Ok(
        json!({"work":summary,"season":season.and_then(|n|seasons.get(&n)).and_then(Option::as_ref),"seasonNames":names}),
    )
}
