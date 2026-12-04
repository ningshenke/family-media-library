use crate::{
    db::{Error, Result},
    edition_html,
    format::{self, Archive, Page},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Position {
    pub page: u32,
    pub offset: u32,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct TocEntry {
    pub title: String,
    pub depth: usize,
    pub path: String,
    pub fragment: Option<String>,
    pub at: Option<Position>,
    pub end: Option<Position>,
}

fn publication_toc(
    raw: &str,
    document: &str,
    ncx: bool,
    spine: &HashSet<&str>,
    assets: &HashMap<String, &'static str>,
) -> Option<(Vec<TocEntry>, bool)> {
    let doc = format::xml(raw).ok()?;
    let root = if ncx {
        format::find(doc.root(), "navMap")?
    } else {
        doc.descendants().find(|n| {
            n.has_tag_name("nav")
                && n.attribute(("http://www.idpf.org/2007/ops", "type"))
                    .unwrap_or("")
                    .split_ascii_whitespace()
                    .any(|t| t == "toc")
        })?
    };
    let mut entries = Vec::new();
    let mut complete = true;
    for node in root
        .descendants()
        .filter(|n| n.has_tag_name(if ncx { "navPoint" } else { "a" }))
    {
        let (label, href, container) = if ncx {
            let Some(label) = node.children().find(|n| n.has_tag_name("navLabel")) else {
                complete = false;
                continue;
            };
            (
                label,
                node.children()
                    .find(|n| n.has_tag_name("content"))
                    .and_then(|n| n.attribute("src")),
                "navPoint",
            )
        } else {
            (node, node.attribute("href"), "ol")
        };
        let Some((path, fragment)) =
            href.and_then(|href| edition_html::target(document, href, assets))
        else {
            complete = false;
            continue;
        };
        if href.is_some_and(|h| h.split_once('#').is_some_and(|(_, f)| !f.is_empty()))
            && fragment.is_none()
        {
            complete = false;
            continue;
        }
        if !assets
            .get(&path)
            .is_some_and(|m| m.starts_with("text/html"))
            && !spine.contains(path.as_str())
        {
            continue;
        }
        let title: String = label
            .descendants()
            .filter(|n| n.is_text())
            .filter_map(|n| n.text())
            .collect();
        let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
        let title = if !title.is_empty() {
            title
        } else {
            label
                .attribute("aria-label")
                .or_else(|| label.descendants().find_map(|n| n.attribute("alt")))
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("目录条目 {}", entries.len() + 1))
        };
        {
            let depth = node
                .ancestors()
                .take_while(|n| *n != root)
                .filter(|n| n.has_tag_name(container))
                .count()
                .saturating_sub(1);
            entries.push(TocEntry {
                title: title.chars().take(240).collect(),
                depth,
                path,
                fragment,
                at: None,
                end: None,
            });
        }
        if entries.len() >= 8192 {
            complete = false;
            break;
        }
    }
    Some((entries, complete))
}

pub struct Navigation {
    entries: Vec<TocEntry>,
    by_path: HashMap<String, Vec<usize>>,
    visited: HashSet<String>,
    complete: bool,
}
impl Navigation {
    pub fn read(
        zip: &mut Archive,
        nav: Option<String>,
        ncx: Option<String>,
        paths: &HashSet<&str>,
        assets: &HashMap<String, &'static str>,
    ) -> Self {
        let mut budget = 16 * 1024 * 1024;
        let (entries, complete) = [(nav, false), (ncx, true)]
            .into_iter()
            .find_map(|(path, old)| {
                let path = path?;
                let xml = format::entry(zip, &path, &mut budget).ok()?;
                publication_toc(&xml, &path, old, paths, assets).filter(|(v, _)| !v.is_empty())
            })
            .unwrap_or_default();
        let mut by_path = HashMap::<String, Vec<usize>>::new();
        for (i, entry) in entries.iter().enumerate() {
            by_path.entry(entry.path.clone()).or_default().push(i);
        }
        Self {
            entries,
            by_path,
            visited: HashSet::new(),
            complete,
        }
    }
    pub fn index_section(
        &mut self,
        body: roxmltree::Node,
        text: &mut String,
        path: &str,
        title: &str,
        book: &mut format::Book,
    ) -> Result<()> {
        let Some(indices) = self.by_path.get(path) else {
            format::body_text(body, text, |_, _| {});
            return book.section(title, text);
        };
        if !self.visited.insert(path.to_owned()) {
            for &i in indices {
                self.entries[i].at = None;
            }
            format::body_text(body, text, |_, _| {});
            return book.section(title, text);
        }
        let first = book.pages.len();
        let mut anchors: HashMap<&str, Option<usize>> = indices
            .iter()
            .filter_map(|&i| self.entries[i].fragment.as_deref())
            .filter(|s| !s.is_empty())
            .map(|s| (s, None))
            .collect();
        format::body_text(body, text, |node, byte| {
            let id = node
                .attribute("id")
                .or_else(|| node.attribute(("http://www.w3.org/XML/1998/namespace", "id")));
            let named = node
                .has_tag_name("a")
                .then(|| node.attribute("name"))
                .flatten()
                .filter(|v| Some(*v) != id);
            for value in [id, named].into_iter().flatten() {
                if let Some(at) = anchors.get_mut(value) {
                    *at = Some(if at.is_none() { byte } else { usize::MAX });
                }
            }
        });
        book.section(title, text)?;
        let pages = &book.pages[first..];
        if pages.is_empty() {
            return Ok(());
        }
        let mut offsets = vec![0usize];
        offsets.extend(
            anchors
                .values()
                .flatten()
                .copied()
                .filter(|&b| b != usize::MAX),
        );
        offsets.sort_unstable();
        offsets.dedup();
        let mut compact = 0;
        let mut byte = 0;
        let mut positions = HashMap::new();
        let mut page = 0;
        let mut page_base = 0;
        let mut units = pages[0].body.chars().filter(|c| !c.is_whitespace()).count();
        for offset in offsets {
            compact += text[byte..offset]
                .chars()
                .filter(|c| !c.is_whitespace())
                .count();
            byte = offset;
            while compact >= page_base + units && page + 1 < pages.len() {
                page_base += units;
                page += 1;
                units = pages[page]
                    .body
                    .chars()
                    .filter(|c| !c.is_whitespace())
                    .count();
            }
            let scalar = pages[page]
                .body
                .chars()
                .enumerate()
                .filter(|(_, c)| !c.is_whitespace())
                .nth(compact - page_base)
                .map(|(i, _)| i);
            if let Some(scalar) = scalar {
                positions.insert(
                    offset,
                    Position {
                        page: (first + page) as u32,
                        offset: scalar as u32,
                    },
                );
            }
        }
        let points: Vec<_> = indices
            .iter()
            .map(|&i| match self.entries[i].fragment.as_deref() {
                None | Some("") => Some(Position {
                    page: first as u32,
                    offset: 0,
                }),
                Some(id) => anchors
                    .get(id)
                    .copied()
                    .flatten()
                    .and_then(|byte| positions.get(&byte).copied()),
            })
            .collect();
        for (&i, position) in indices.iter().zip(points) {
            self.entries[i].at = position;
        }
        Ok(())
    }
    fn finish_ranges(&mut self, pages: usize) {
        // An unresolved or backwards delimiter cannot certify which text follows a selected entry.
        let marked: Vec<_> = self.entries.iter().filter_map(|e| e.at).collect();
        if !self.complete || marked.windows(2).any(|w| w[1] < w[0]) {
            return;
        }
        let eof = Position {
            page: pages as u32,
            offset: 0,
        };
        let mut following: Vec<usize> = Vec::new();
        for i in (0..self.entries.len()).rev() {
            let here = &self.entries[i];
            while following
                .last()
                .is_some_and(|j| self.entries[*j].depth > here.depth)
            {
                following.pop();
            }
            let end = following.last().map_or(Some(eof), |&j| {
                let next = &self.entries[j];
                if here.at == next.at {
                    next.end
                } else {
                    next.at
                }
            });
            self.entries[i].end = end.filter(|p| self.entries[i].at.is_some_and(|at| *p > at));
            following.push(i);
        }
    }
    pub fn finish(mut self, pages: usize) -> Vec<TocEntry> {
        self.finish_ranges(pages);
        self.entries
    }
}

pub fn store(
    db: &Connection,
    id: &str,
    mut entries: Vec<TocEntry>,
    pages: &[Page],
    new: bool,
) -> Result<()> {
    if !new && !entries.is_empty() {
        // Legacy books keep their original text pages and notes. Only map to matching indexed text.
        let mut q = db.prepare("SELECT number,body FROM pages WHERE book=? ORDER BY number")?;
        let mut rows = q.query([id])?;
        let mut count = 0;
        let mut matches = true;
        while let Some(row) = rows.next()? {
            let page = row.get::<_, u32>(0)? as usize;
            let body = row.get_ref(1)?.as_str().map_err(Error::internal)?;
            if page != count || pages.get(page).is_none_or(|p| p.body != body) {
                matches = false;
                break;
            }
            count += 1;
        }
        if !matches || count != pages.len() {
            for e in &mut entries {
                e.at = None;
                e.end = None;
            }
        }
    }
    db.execute("INSERT INTO publication_navigation(book,entries) VALUES(?,?) ON CONFLICT(book) DO UPDATE SET entries=excluded.entries",
        params![id,serde_json::to_string(&entries).map_err(Error::internal)?])?;
    Ok(())
}

pub fn entries(db: &Connection, id: &str) -> Result<Vec<TocEntry>> {
    let json: Option<String> = db
        .query_row(
            "SELECT entries FROM publication_navigation WHERE book=?",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    match json {
        Some(s) => serde_json::from_str(&s).map_err(Error::internal),
        None => Ok(Vec::new()),
    }
}

pub fn preface(entries: &[TocEntry]) -> Option<Position> {
    entries.first()?.end?;
    entries.first()?.at.filter(|p| p.page > 0 || p.offset > 0)
}
pub fn text_toc(db: &Connection, id: &str) -> Result<Vec<serde_json::Value>> {
    let mut ordered = std::collections::BTreeMap::<Position, (usize, serde_json::Value)>::new();
    let entries = entries(db, id)?;
    if preface(&entries).is_some() {
        let start = Position { page: 0, offset: 0 };
        let row = serde_json::json!({"page":0,"offset":0,"title":"目录前正文","publicationEntry":entries.len()});
        ordered.insert(start, (0, row));
    }
    for (i, e) in entries.into_iter().enumerate() {
        if let Some(at) = e.at
            && ordered.get(&at).is_none_or(|(depth, _)| *depth <= e.depth)
        {
            let row = serde_json::json!({"page":at.page,"offset":at.offset,"title":e.title,"publicationEntry":i});
            ordered.insert(at, (e.depth, row));
        }
    }
    Ok(ordered.into_values().map(|(_, row)| row).collect())
}
