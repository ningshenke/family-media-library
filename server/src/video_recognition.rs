use crate::{
    db::{Error, Result},
    episode_names,
    video_scan::Scanned,
};
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Default, Clone, serde::Serialize)]
pub(crate) struct Nfo {
    kind: String,
    title: Option<String>,
    show: Option<String>,
    year: Option<u16>,
    genre: Option<String>,
    synopsis: Option<String>,
    season: Option<u16>,
    episode: Option<u16>,
    multiple: bool,
}
pub(crate) const LIMIT: u64 = 512 * 1024;

fn read_nfo(root: &Path, path: &Path) -> Result<Nfo> {
    let real = root.join(path).canonicalize()?;
    if !real.starts_with(root) {
        return Err(Error::bad("NFO 超出视频目录"));
    }
    let file = File::open(&real)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > LIMIT {
        return Err(Error::bad("NFO 须为不超过 512 KiB 的普通文件"));
    }
    let mut body = String::new();
    file.take(LIMIT + 1).read_to_string(&mut body)?;
    if body.len() as u64 > LIMIT {
        return Err(Error::bad("NFO 超出大小限制"));
    }
    parse_nfo(&body)
}

pub(crate) fn parse_nfo(body: &str) -> Result<Nfo> {
    let tree = roxmltree::Document::parse_with_options(
        body.trim_start_matches('\u{feff}'),
        roxmltree::ParsingOptions {
            nodes_limit: 12000,
            ..Default::default()
        },
    )
    .map_err(|_| Error::bad("NFO 不是有效的 UTF-8 XML"))?;
    let root = tree.root_element();
    let kind = root.tag_name().name();
    if !matches!(kind, "movie" | "episodedetails" | "tvshow" | "season") {
        return Err(Error::bad("未识别的影视 NFO 根元素"));
    }
    let values = |name: &str, max: usize| -> Vec<String> {
        root.children()
            .filter(|n| n.has_tag_name(name))
            .filter_map(|n| {
                let text = n.text()?.trim();
                (!text.is_empty()).then(|| text.chars().take(max).collect())
            })
            .collect()
    };
    let field = |name: &str, max| values(name, max).into_iter().next();
    let num = |name: &str| field(name, 12).and_then(|s| s.parse::<u16>().ok());
    let genres = values("genre", 160).join("、");
    Ok(Nfo {
        kind: kind.into(),
        title: field("title", 240),
        show: field("showtitle", 240),
        year: num("year").filter(|&n| (1..=9999).contains(&n)),
        synopsis: field("plot", 6000).or_else(|| field("outline", 6000)),
        genre: (!genres.is_empty()).then(|| genres.chars().take(160).collect()),
        season: num("seasonnumber")
            .or_else(|| num("season"))
            .filter(|&n| n <= 999),
        episode: num("episode").filter(|&n| (1..=9999).contains(&n)),
        multiple: values("episode", 12).len() > 1,
    })
}

#[derive(Default)]
pub struct Sidecars {
    expressions: HashMap<String, regex_lite::Regex>,
    paths: HashMap<PathBuf, PathBuf>,
    cache: HashMap<PathBuf, std::result::Result<Nfo, String>>,
}

fn key(path: &Path) -> PathBuf {
    path.with_file_name(
        path.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase(),
    )
}

impl Sidecars {
    pub fn add(&mut self, path: PathBuf) {
        let entry = self.paths.entry(key(&path)).or_insert_with(|| path.clone());
        if path < *entry {
            *entry = path;
        }
    }
    fn get(&mut self, root: &Path, path: &Path) -> Result<Option<&Nfo>> {
        let Some(relative) = self.paths.get(&key(path)) else {
            return Ok(None);
        };
        self.cache
            .entry(relative.clone())
            .or_insert_with(|| {
                read_nfo(root, relative).map_err(|e| format!("{}：{}", relative.display(), e.1))
            })
            .as_ref()
            .map(Some)
            .map_err(|e| Error::bad(e.clone()))
    }
}

#[derive(Clone, serde::Serialize, PartialEq, Eq)]
pub struct Group {
    pub id: String,
    pub title: String,
    pub folder: String,
    pub season: u16,
    #[serde(rename = "seasonName", skip_serializing_if = "Option::is_none")]
    pub season_name: Option<String>,
    pub episode: u16,
}
impl Group {
    pub fn read(db: &Connection, id: &str) -> Result<Option<Self>> {
        use rusqlite::OptionalExtension;
        Ok(db.prepare_cached("SELECT series_key,series,folder,season,episode,season_name FROM video_recognition WHERE video=? AND series_key IS NOT NULL")?
            .query_row([id],|r|Ok(Self{id:r.get(0)?,title:r.get(1)?,folder:r.get(2)?,season:r.get(3)?,episode:r.get(4)?,season_name:r.get(5)?})).optional()?)
    }
}

#[derive(Default, serde::Serialize)]
pub struct Detected {
    file_title: String,
    pub title: Option<String>,
    pub year: Option<u16>,
    genre: Option<String>,
    synopsis: Option<String>,
    group: Option<String>,
    folder: Option<String>,
    show: Option<String>,
    season: Option<u16>,
    episode: Option<u16>,
    season_name: Option<String>,
    pub evidence: Option<String>,
    pub file_note: Option<String>,
    pub review_filename: bool,
    pub filename: crate::video_filename::Fields,
    pub priority: u8,
}

fn filename(p: &Path) -> &str {
    p.file_name().and_then(|s| s.to_str()).unwrap_or("")
}

pub fn recognize(
    root: &Path,
    movie: &Scanned,
    files: &mut Sidecars,
    policy: Option<&crate::video_rules::Policy>,
) -> Result<Detected> {
    let path = Path::new(&movie.path);
    let dir = path.parent().unwrap_or(Path::new(""));
    // Managed uploads keep each file in a same-named directory for atomic publication.
    let layout = if dir.parent() == Some(Path::new("上传")) && dir.file_name() == path.file_name()
    {
        Path::new("上传")
    } else {
        dir
    };
    let mut item = files.get(root, &path.with_extension("nfo"))?.cloned();
    if item.is_none() {
        item = files.get(root, &dir.join("movie.nfo"))?.cloned();
    }
    let item = item.unwrap_or_default();
    let capture = crate::video_filename::parse(
        path,
        policy.and_then(|p| p.filename.as_ref()),
        &mut files.expressions,
    )?;
    let mut result = Detected {
        filename: capture.fields,
        file_note: capture.note,
        review_filename: capture.review,
        file_title: movie.title.clone(),
        title: item.title,
        year: item.year,
        genre: item.genre,
        synopsis: item.synopsis,
        priority: if item.kind.is_empty() { 0 } else { 2 },
        ..Detected::default()
    };
    use crate::video_rules::Mode;
    let forced = policy.filter(|p| matches!(p.mode, Mode::Series | Mode::Season));
    if policy.is_some_and(|p| p.mode == Mode::Movie)
        || (item.kind == "movie" && forced.is_none())
        || item.multiple
    {
        return Ok(result);
    }
    let named_season = episode_names::season_folder(filename(layout));
    let local_season = files
        .get(root, &dir.join("season.nfo"))?
        .and_then(|n| n.season);
    let hint = item
        .season
        .or(local_season)
        .or(named_season)
        .or_else(|| forced.and_then(|p| p.season))
        .or_else(|| forced.map(|_| 1));
    let parsed = episode_names::episode(&movie.title, hint);
    let explicit_season = parsed
        .as_ref()
        .filter(|p| p.explicit_season)
        .map(|p| p.season);
    let inferred = item
        .season
        .map(|n| (n, "单集 NFO"))
        .or_else(|| local_season.map(|n| (n, "季 NFO")))
        .or_else(|| capture.season.map(|n| (n, "文件名正则")))
        .or_else(|| explicit_season.map(|n| (n, "文件名")))
        .or_else(|| named_season.map(|n| (n, "季目录名")));
    let assigned = forced.filter(|p| p.mode == Mode::Season || inferred.is_none());
    let (season, basis) = if let Some(p) = assigned {
        if p.season_name.is_some() {
            (Some(0), "目录规则中的名称")
        } else {
            (Some(p.season.unwrap_or(1)), "目录规则")
        }
    } else {
        (inferred.map(|v| v.0), inferred.map(|v| v.1).unwrap_or(""))
    };
    let order_episode = forced
        .and(result.filename.order)
        .filter(|n| (1..=9999).contains(n))
        .map(|n| n as u16);
    let from_pattern = capture.episode.or(order_episode);
    let episode = item
        .episode
        .or(from_pattern)
        .or_else(|| parsed.as_ref().map(|p| p.episode));
    let (Some(season), Some(episode)) = (season, episode) else {
        return Ok(result);
    };
    let parent = if named_season.is_some() || local_season.is_some() {
        layout.parent().unwrap_or(layout)
    } else {
        layout
    };
    let mut series_dir = parent;
    let mut show = item.show;
    for ancestor in layout.ancestors().take(64) {
        if let Some(nfo) = files.get(root, &ancestor.join("tvshow.nfo"))? {
            series_dir = ancestor;
            show = show.or_else(|| nfo.title.clone());
            result.year = result.year.or(nfo.year);
            break;
        }
    }
    show = show.or(capture.show);
    if let Some(rule) = forced {
        series_dir = Path::new(&rule.folder);
        show = rule
            .title
            .clone()
            .or(show)
            .or_else(|| series_dir.file_name()?.to_str().map(str::to_owned));
    }
    let prefix = parsed.map(|p| p.prefix).unwrap_or("");
    let fallback = if named_season.is_some() && !filename(parent).is_empty() {
        filename(parent)
    } else if !prefix.is_empty() {
        prefix
    } else {
        filename(parent)
    };
    let Some(show) =
        show.or_else(|| (!fallback.is_empty() && fallback != "上传").then(|| fallback.to_owned()))
    else {
        return Ok(result);
    };
    let episode_basis = if item.episode.is_some() {
        "单集 NFO"
    } else if from_pattern.is_some() {
        "文件名正则"
    } else {
        "文件名"
    };
    result.evidence = Some(format!("季分组来自{basis}，集号来自{episode_basis}"));
    let mut hash = Sha256::new();
    // The relative directory and title distinguish identically named shows in separate libraries.
    let folder = series_dir.to_string_lossy().replace('\\', "/");
    hash.update(folder.as_bytes());
    result.folder = Some(folder);
    hash.update([0]);
    hash.update(show.as_bytes());
    result.group = Some(format!("{:x}", hash.finalize()));
    result.show = Some(show);
    result.season_name = if basis == "文件名正则" {
        capture.season_name
    } else {
        assigned.and_then(|p| p.season_name.clone())
    };
    result.season = Some(season);
    result.episode = Some(episode);
    result.priority += 1;
    Ok(result)
}

impl Detected {
    pub fn group(&self) -> Option<Group> {
        Some(Group {
            id: self.group.clone()?,
            title: self.show.clone()?,
            folder: self.folder.clone()?,
            season: self.season?,
            season_name: self.season_name.clone(),
            episode: self.episode?,
        })
    }
    pub fn retain_group(&mut self, old: Option<Group>) {
        self.priority -= u8::from(self.group.is_some());
        self.group = None;
        self.show = None;
        self.folder = None;
        self.season = None;
        self.season_name = None;
        self.episode = None;
        if let Some(group) = old {
            self.priority += 1;
            self.group = Some(group.id);
            self.show = Some(group.title);
            self.folder = Some(group.folder);
            self.season = Some(group.season);
            self.season_name = group.season_name;
            self.episode = Some(group.episode);
        }
    }
    pub fn index(&self, db: &Connection, id: &str, publish_filename: bool) -> Result<()> {
        if publish_filename {
            self.filename.save(db, id)?;
        }
        db.execute("DELETE FROM video_recognition WHERE video=?", [id])?;
        if self.priority != 0 {
            db.execute("INSERT OR IGNORE INTO video_recognition(video,file_title,title,year,genre,synopsis,series_key,series,season,episode,folder,season_name)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",params![id,self.file_title,self.title,self.year,self.genre,self.synopsis,self.group,self.show,self.season,self.episode,self.folder,self.season_name])?;
        }
        Ok(())
    }
}
