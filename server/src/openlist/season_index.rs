use super::*;
use crate::episode_names;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
struct Info {
    kind: String,
    title: Option<String>,
    show: Option<String>,
    season: Option<u16>,
    episode: Option<u16>,
    multiple: bool,
}
type Folders<'a> = HashMap<&'a str, Option<&'a Info>>;

fn parent(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}

// Stop at the nearest declaration, even if it is unreadable or ambiguous.
// An enclosing directory must not claim a different series below this point.
fn show_folder<'a>(mut dir: &'a str, shows: &Folders<'a>) -> Option<(&'a str, &'a Info)> {
    loop {
        if let Some(info) = shows.get(dir) {
            return info.filter(|n| n.kind == "tvshow").map(|n| (dir, n));
        }
        if dir.is_empty() {
            return None;
        }
        dir = parent(dir).0;
    }
}

fn pending_ancestor(mut dir: &str, paths: &HashSet<&str>) -> bool {
    if paths.is_empty() {
        return false;
    }
    loop {
        if paths.contains(dir) {
            return true;
        }
        if dir.is_empty() {
            return false;
        }
        dir = parent(dir).0;
    }
}

pub(super) fn recognize(
    db: &Connection,
    c: &Config,
    files: &[File],
    assets: &[File],
    pending: &HashSet<String>,
) -> Result<organize::Groups> {
    let base = format!("{}/", c.root.trim_end_matches('/'));
    let mut q=db.prepare("SELECT id,json_extract(info,'$.info.kind'),json_extract(info,'$.info.title'),
        json_extract(info,'$.info.show'),json_extract(info,'$.info.season'),json_extract(info,'$.info.episode'),
        coalesce(json_extract(info,'$.info.multiple'),0) FROM nas_sidecar_files WHERE library=? AND info IS NOT NULL")?;
    let docs = q
        .query_map([&c.id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                Info {
                    kind: r.get(1)?,
                    title: r.get(2)?,
                    show: r.get(3)?,
                    season: r.get(4)?,
                    episode: r.get(5)?,
                    multiple: r.get(6)?,
                },
            ))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    if docs.is_empty() && pending.is_empty() {
        return Ok(organize::Groups::new());
    }
    let mut pending_folders = HashSet::new();
    let mut pending_shows = HashSet::new();
    let mut pending_items = HashSet::new();
    let mut shows = Folders::new();
    let mut seasons = Folders::new();
    for a in assets {
        let dest = if a.name.eq_ignore_ascii_case("tvshow.nfo") {
            &mut shows
        } else if a.name.eq_ignore_ascii_case("season.nfo") {
            &mut seasons
        } else {
            continue;
        };
        let rel = a.path.strip_prefix(&base).ok_or_else(missing)?;
        if pending.contains(&a.id) {
            if a.name.eq_ignore_ascii_case("season.nfo") {
                pending_folders.insert(parent(rel).0);
            } else {
                pending_shows.insert(parent(rel).0);
            }
        }
        dest.entry(parent(rel).0)
            .and_modify(|v| *v = None)
            .or_insert(docs.get(&a.id));
    }
    // Direct associations already obey case and directory boundaries. Duplicate
    // item NFOs do not supply an authoritative episode number.
    let mut q=db.prepare("SELECT j.file,j.sidecar FROM nas_sidecar_links j JOIN nas_sidecar_files a ON a.id=j.sidecar
        WHERE a.library=? AND a.format='NFO' AND lower(a.name) NOT IN('tvshow.nfo','season.nfo','movie.nfo')")?;
    let mut item_docs = HashMap::<String, Option<&Info>>::new();
    for pair in q.query_map([&c.id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })? {
        let (file, id) = pair?;
        if pending.contains(&id) {
            pending_items.insert(file.clone());
        }
        item_docs
            .entry(file)
            .and_modify(|v| *v = None)
            .or_insert(docs.get(&id));
    }
    // Use the established file-name-derived key when a recognized series already
    // owns this folder. Editing the display title in tvshow.nfo cannot change it.
    let mut established = HashMap::<String, Option<String>>::new();
    let mut videos = Vec::new();
    for f in files.iter().filter(|f| f.mime.starts_with("video/")) {
        let path = f.path.strip_prefix(&base).ok_or_else(missing)?;
        let g = organize::group(path, &f.mime, &c.id, &c.root);
        if g.kind == "series" {
            established
                .entry(g.folder.clone())
                .and_modify(|v| {
                    if v.as_deref() != Some(&g.title) {
                        *v = None;
                    }
                })
                .or_insert_with(|| Some(g.title.clone()));
        }
        videos.push((f, path, g));
    }
    let mut overrides = organize::Groups::new();
    for (f, path, old) in videos {
        let (dir, name) = parent(path);
        if pending_items.contains(&f.id)
            || pending_folders.contains(dir)
            || pending_ancestor(dir, &pending_shows)
        {
            if let Some(prior) = organize::prior_video(db, &c.id, &f.id)? {
                overrides.insert(f.id.clone(), prior);
            }
            continue;
        }
        let stem = name.rsplit_once('.').unwrap().0;
        let item = item_docs.get(&f.id).copied().flatten();
        if item.is_some_and(|n| n.kind == "movie" || n.multiple) {
            if old.kind != "film" {
                overrides.insert(f.id.clone(), organize::film(&c.id, path, dir, stem));
            }
            continue;
        }
        let item = item.filter(|n| n.kind == "episodedetails");
        let season = seasons
            .get(dir)
            .copied()
            .flatten()
            .filter(|n| n.kind == "season")
            .and_then(|n| n.season);
        let named = episode_names::season_folder(if dir.is_empty() {
            parent(&c.root).1
        } else {
            parent(dir).1
        });
        let show = show_folder(dir, &shows);
        if item.is_none() && season.is_none() && show.is_none() {
            continue;
        }
        let parsed = episode_names::episode(stem, named.or(season));
        let ep = item
            .and_then(|n| n.episode)
            .or_else(|| parsed.as_ref().map(|p| p.episode));
        let num = item
            .and_then(|n| n.season)
            .or_else(|| {
                parsed
                    .as_ref()
                    .filter(|p| p.explicit_season)
                    .map(|p| p.season)
            })
            .or(named)
            .or(season);
        let (Some(number), Some(episode)) = (num, ep) else {
            continue;
        };
        let implied = if named.is_some() || season.is_some() {
            parent(dir).0
        } else {
            dir
        };
        let item_show = item.and_then(|i| i.show.as_deref());
        let anchor = show.filter(|(folder, info)| {
            *folder == implied
                || season.is_some()
                || (item.is_some()
                    && item_show
                        .zip(info.title.as_deref())
                        .is_none_or(|(a, b)| a == b))
        });
        let folder = anchor.map_or(implied, |(folder, _)| folder);
        let prefix = parsed.as_ref().map(|p| p.prefix).filter(|s| !s.is_empty());
        let label = match (anchor, item_show, established.get(folder)) {
            (None, Some(title), _) => title,
            (_, _, Some(Some(title))) => title.as_str(),
            (_, _, Some(None)) => {
                if old.kind == "series" && old.folder == folder {
                    old.title.as_str()
                } else {
                    continue;
                }
            }
            (Some(_), _, None) => parent(folder).1,
            (None, None, None) => prefix.unwrap_or(parent(folder).1),
        };
        let group = organize::series(
            &c.id,
            folder,
            if label.is_empty() {
                "本目录剧集"
            } else {
                label
            },
            number,
            episode,
        );
        overrides.insert(f.id.clone(), group);
    }
    Ok(overrides)
}
