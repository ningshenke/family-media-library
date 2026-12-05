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
    files: HashMap<Option<u16>, Vec<String>>,
}

// Match the same directories and work IDs used by the season selector. A folder
// holding different works (or seasons for season.nfo) has no single owner.
pub(super) fn plan(
    c: &Config,
    files: &[File],
    assets: &[File],
    overrides: &organize::Groups,
) -> Vec<Entry> {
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
        let fallback;
        let g = if let Some(group) = overrides.get(&f.id) {
            group
        } else {
            fallback = organize::group(path, &f.mime, &c.id, &c.root);
            &fallback
        };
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
                files: HashMap::new(),
            });
            if entry.work != g.key {
                conflicts.insert(a.id.as_str());
            }
            entry.files.entry(season).or_default().push(f.id.clone());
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

#[derive(Default)]
pub(super) struct Metadata {
    pub(super) updates: HashMap<String, String>,
    pub(super) pending: HashSet<String>,
    pub(super) invalid_items: usize,
}

// Resolve the declarations before grouping. Exact video/sidecar associations are
// still decided in sidecars::index, including its case-sensitive matching rules.
pub(super) async fn load(
    s: &Store,
    c: &Config,
    files: &[File],
    assets: &[File],
) -> Result<Metadata> {
    let mut folders = HashSet::new();
    let mut parents = HashSet::new();
    let mut stems = HashSet::new();
    for f in files.iter().filter(|f| f.mime.starts_with("video/")) {
        let (dir, name) = f.path.rsplit_once('/').unwrap();
        stems.insert((dir, name.rsplit_once('.').unwrap().0.to_lowercase()));
        if folders.insert(dir) {
            let mut ancestor = dir;
            while parents.insert(ancestor) {
                let Some((up, _)) = ancestor.rsplit_once('/') else {
                    break;
                };
                ancestor = up;
            }
        }
    }
    let mut relevant: Vec<_> = assets
        .iter()
        .filter(|a| {
            if a.mime != "NFO" {
                return false;
            }
            let (dir, name) = a.path.rsplit_once('/').unwrap();
            match Scope::named(name) {
                Some(Scope::Series) => parents.contains(dir),
                Some(_) => folders.contains(dir),
                None => stems.contains(&(dir, name.rsplit_once('.').unwrap().0.to_lowercase())),
            }
        })
        .collect();
    // Folder declarations can identify many episodes before reading individual plots.
    relevant.sort_by_key(|a| Scope::named(&a.name).is_none());
    if relevant.is_empty() {
        return Ok(Metadata::default());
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
    let list = &relevant;
    let mut pending = stream::iter((0..list.len()).filter(|&i| !cached.contains(&list[i].id)))
        .map(|i| async move { (i, sidecars::fetch(s, c, list[i]).await) })
        .buffer_unordered(4);
    let mut metadata = Metadata {
        invalid_items: 0,
        updates: HashMap::new(),
        pending: list
            .iter()
            .filter(|a| !cached.contains(&a.id))
            .map(|a| a.id.clone())
            .collect(),
    };
    let mut bytes = 0;
    let deadline = Instant::now() + Duration::from_secs(90);
    while let Ok(Some((i, doc))) = timeout_at(deadline, pending.next()).await {
        if doc.is_ok()
            || doc
                .as_ref()
                .is_err_and(|error| error.0 == StatusCode::BAD_REQUEST)
        {
            metadata.pending.remove(&list[i].id);
        }
        if doc
            .as_ref()
            .is_err_and(|error| error.0 == StatusCode::BAD_REQUEST)
            && Scope::named(&list[i].name).is_none()
        {
            metadata.invalid_items += 1;
        }
        if let Ok(doc) = doc {
            let text = doc.to_string();
            bytes += text.len();
            metadata.updates.insert(list[i].id.clone(), text);
            if bytes >= 24 * 1024 * 1024 {
                break;
            }
        }
    }
    Ok(metadata)
}

pub(super) fn cache(
    db: &Connection,
    library: &str,
    assets: &[File],
    mut updates: HashMap<String, String>,
) -> Result<()> {
    let mut save = db.prepare(
        "INSERT INTO nas_sidecar_files(id,library,path,name,format,size,modified,info)
        VALUES(?,?,?,?,'NFO',?,?,?) ON CONFLICT(id) DO UPDATE SET info=excluded.info",
    )?;
    for a in assets {
        if let Some(doc) = updates.remove(&a.id) {
            save.execute(params![
                a.id, library, a.path, a.name, a.size, a.modified, doc
            ])?;
        }
    }
    Ok(())
}

pub(super) fn apply(
    db: &Connection,
    library: &str,
    entries: Vec<Entry>,
    assets: &[File],
    pending: &HashSet<String>,
) -> Result<usize> {
    let mut unread = 0;
    let mut get = db.prepare(
        "SELECT json_extract(info,'$.info.kind'),json_extract(info,'$.info.title'),
        json_extract(info,'$.info.season') FROM nas_sidecar_files WHERE id=?",
    )?;
    let mut link =
        db.prepare("INSERT OR IGNORE INTO nas_sidecar_links(file,sidecar) VALUES(?,?)")?;
    let mut rename = db.prepare("UPDATE nas_works SET title=? WHERE library=? AND id=?")?;
    for mut e in entries {
        let a = e.asset;
        let (kind, title, number): (Option<String>, Option<String>, Option<u16>) = get
            .query_row([&a.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()?
            .unwrap_or_default();
        let files = if e.scope == Scope::Season && number.is_some() {
            e.files.remove(&number)
        } else if e.files.len() == 1 {
            e.files.into_values().next()
        } else {
            None
        };
        let Some(files) = files.filter(|_| kind.as_deref() == Some(e.scope.kind())) else {
            if !pending.contains(&a.id) {
                unread += 1;
            }
            continue;
        };
        for f in files {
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
    // Even when a large scan ran out of metadata time before reading the episodes,
    // keep parsed declarations from this snapshot. Unlinked documents have no public access.
    let current: HashSet<_> = assets
        .iter()
        .filter(|a| a.mime == "NFO")
        .map(|a| a.id.as_str())
        .collect();
    let mut orphaned = db.prepare(
        "SELECT id,info IS NOT NULL FROM nas_sidecar_files WHERE library=?
        AND NOT EXISTS(SELECT 1 FROM nas_sidecar_links WHERE sidecar=nas_sidecar_files.id)",
    )?;
    let mut stale = Vec::new();
    for row in orphaned.query_map([library], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
    })? {
        let (id, parsed) = row?;
        if !parsed || !current.contains(id.as_str()) {
            stale.push(id);
        }
    }
    let mut remove = db.prepare("DELETE FROM nas_sidecar_files WHERE id=? AND library=?")?;
    for id in stale {
        remove.execute(params![id, library])?;
    }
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
