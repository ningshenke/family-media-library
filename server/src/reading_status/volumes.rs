//! Work pages for the shared gallery. Sort a narrow index first. Only join
//! covers, page layouts and detailed reading records for the visible works.
//! Grouping happens *after* checking access, before counting and slicing.
use super::{BOOKS, CATALOG, ListOptions, state};
use crate::{
    comic_series::{Chapter, Series},
    db::{Error, Result},
};
use icu_collator::{
    Collator,
    options::{CollatorOptions, Strength},
};
use icu_locale_core::locale;
use icu_normalizer::ComposingNormalizer;
use regex_lite::Regex;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

const SIZE: usize = 72;
const ACCESS: &str = "EXISTS(SELECT 1 FROM book_access WHERE book=b.id AND owner IN(0,?1))";

struct Entry {
    id: String,
    title: String,
    author: String,
    kind: &'static str,
    added: i64,
    last: i64,
    started: bool,
    shelved: bool,
    matches: bool,
}

fn scan(
    db: &Connection,
    uid: i64,
    order: &str,
    query: &str,
    groups: &[Series],
) -> Result<Vec<Entry>> {
    // Do not parse or even project every metadata record on normal page turns.
    let fields = if !query.is_empty() {
        "json_extract(b.fields,'$.author'), json_extract(b.fields,'$.series'), json_extract(b.fields,'$.tags')"
    } else if order == "author" {
        "json_extract(b.fields,'$.author'), NULL,NULL"
    } else {
        "NULL,NULL,NULL"
    };
    // The common title order needs no per-book reads of the shelf, history or
    // arrival index. A separately shelved or started preview must stay visible.
    let (arrival, history) = match order {
        "added" => ("(SELECT rowid FROM books WHERE id=b.id)", false),
        "read" => ("0", true),
        "author" => ("0", !groups.is_empty()),
        _ => ("0", false),
    };
    let preview = groups.iter().any(|s| s.preview.is_some());
    let (started, last, joins) = if history {
        (
            "p.page IS NOT NULL",
            "max(coalesce(p.updated_at,0),coalesce(v.opened_at,0))",
            "LEFT JOIN progress p ON p.book=b.id AND p.user_id=?1
         LEFT JOIN book_last_opened v ON v.book=b.id AND v.user_id=?1",
        )
    } else if preview {
        (
            "p.page IS NOT NULL",
            "0",
            "LEFT JOIN progress p ON p.book=b.id AND p.user_id=?1",
        )
    } else {
        ("0", "0", "")
    };
    let shelved = if preview {
        "EXISTS(SELECT 1 FROM shelf WHERE user_id=?1 AND book=b.id)"
    } else {
        "0"
    };
    let mut q = db.prepare(&format!(
        "{CATALOG}
        SELECT b.id,b.title,b.format,{arrival},{started},{shelved},{last},{fields}
        FROM catalog b {joins}
        WHERE {ACCESS} ORDER BY b.title,b.id"
    ))?;
    let rows = q.query_map([uid], |r| {
        let title: String = r.get(1)?;
        let author = r.get::<_, Option<String>>(7)?.unwrap_or_default();
        let kind = match r.get::<_, String>(2)?.as_str() {
            "cbz" | "comic-dir" => "comic",
            "pdf" => "pdf",
            _ => "text",
        };
        let contains = |s: &str| s.to_lowercase().contains(query);
        let matches = query.is_empty()
            || contains(&title)
            || contains(&author)
            || r.get::<_, Option<String>>(8)?
                .as_deref()
                .is_some_and(contains)
            || match r.get::<_, Option<String>>(9)? {
                Some(raw) => crate::metadata::decode::<Vec<String>>(raw)?
                    .iter()
                    .any(|s| contains(s)),
                None => false,
            };
        Ok(Entry {
            id: r.get(0)?,
            title,
            author,
            kind,
            added: r.get(3)?,
            started: r.get(4)?,
            shelved: r.get(5)?,
            last: r.get(6)?,
            matches,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn reading_ids(db: &Connection, uid: i64) -> Result<HashSet<String>> {
    // Reuse the gallery's exact progress rules, including the automatic 99%
    // threshold and manual marks. An off-shelf checkpoint is still readable.
    let mut q = db.prepare(&format!(
        "{CATALOG} {BOOKS} WHERE (p.page IS NOT NULL OR m.mark='reading') AND {ACCESS}"
    ))?;
    let mut rows = q.query([uid])?;
    let mut ids = HashSet::new();
    while let Some(row) = rows.next()? {
        let s = state(row)?;
        if s.mark.as_deref() != Some("finished") && s.effective.as_deref() != Some("finished") {
            ids.insert(row.get(0)?);
        }
    }
    Ok(ids)
}

fn fold(s: &str) -> String {
    ComposingNormalizer::new_nfkc()
        .normalize(s)
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect()
}

struct Search {
    key: String,
    number: Option<u32>,
    issue: Option<(String, u32)>,
}
impl Search {
    fn new(query: &str) -> Self {
        static ISSUE: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"^(.+?)(?:\s*第|\s+)\s*0*([0-9]+)[话話回]?$").unwrap());
        let key = fold(query);
        let number = key.strip_prefix('第').unwrap_or(&key);
        let number = number.strip_suffix(['话', '話', '回']).unwrap_or(number);
        let number = number
            .bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| number.parse().ok())
            .flatten();
        let issue = ISSUE
            .captures(&ComposingNormalizer::new_nfkc().normalize(query))
            .and_then(|m| Some((fold(&m[1]), m[2].parse().ok()?)));
        Self { key, number, issue }
    }
    fn matches(&self, c: &Chapter, folder: &str, entry: &Entry) -> bool {
        if self.key.is_empty() || folder.contains(&self.key) {
            return true;
        }
        if let Some(n) = self.number {
            return c.number == Some(n);
        }
        if let Some((ref name, n)) = self.issue
            && folder.contains(name)
        {
            return c.number == Some(n);
        }
        entry.matches || fold(&c.label).contains(&self.key)
    }
}

struct Work<'a> {
    key: String,
    title: String,
    representative: &'a Entry,
    position: usize,
    added: i64,
    series: Option<usize>,
    subset: Vec<usize>,
    preview: bool,
}

struct Catalog<'a> {
    entries: &'a [Entry],
    groups: &'a [Series],
    index: HashMap<&'a str, usize>,
    reading: Option<HashSet<String>>,
    search: Search,
}
impl<'a> Catalog<'a> {
    fn works(&self, kind: &str, reading: bool, search: bool) -> Vec<Work<'a>> {
        let mut result = Vec::new();
        let mut grouped = HashSet::new();
        let mut previews = HashSet::new();
        let eligible =
            |e: &Entry| !reading || self.reading.as_ref().is_none_or(|set| set.contains(&e.id));
        for (g, group) in self.groups.iter().enumerate() {
            if let Some(id) = &group.preview {
                previews.insert(id.as_str());
            }
            let folder = if search {
                fold(&group.folder)
            } else {
                String::new()
            };
            let mut subset = Vec::new();
            let mut position = usize::MAX;
            let mut added = 0;
            let mut recent: Option<&Entry> = None;
            let mut numbered = false;
            for (i, c) in group.chapters.iter().enumerate() {
                let j = self.index[c.book.as_str()];
                let e = &self.entries[j];
                added = added.max(e.added);
                grouped.insert(j);
                if !eligible(e) || (search && !self.search.matches(c, &folder, e)) {
                    continue;
                }
                subset.push(i);
                position = position.min(j);
                if recent.is_none_or(|last| {
                    if last.started {
                        e.started && e.last > last.last
                    } else {
                        e.started || (!numbered && c.number.is_some())
                    }
                }) {
                    recent = Some(e);
                    numbered = c.number.is_some();
                }
            }
            let Some(entry) = recent else { continue };
            if let Some(id) = &group.preview {
                let j = self.index[id.as_str()];
                let e = &self.entries[j];
                if !e.shelved && !e.started {
                    grouped.insert(j);
                }
            }
            if kind.is_empty() || kind == "comic" {
                result.push(Work {
                    key: format!("series/{}", group.folder),
                    title: group.name().to_owned(),
                    representative: entry,
                    position,
                    added,
                    series: Some(g),
                    subset,
                    preview: false,
                });
            }
        }
        for (i, e) in self.entries.iter().enumerate() {
            if grouped.contains(&i)
                || !eligible(e)
                || (search && !e.matches)
                || (!kind.is_empty() && kind != e.kind)
            {
                continue;
            }
            let preview = previews.contains(e.id.as_str());
            result.push(Work {
                key: format!("book/{}", e.id),
                title: if preview {
                    format!("{} · 分话首图", e.title)
                } else {
                    e.title.clone()
                },
                representative: e,
                position: i,
                added: e.added,
                series: None,
                subset: Vec::new(),
                preview,
            });
        }
        result
    }
}

pub(super) fn select(
    db: &Connection,
    uid: i64,
    options: &ListOptions,
    page: u32,
    series: &mut Vec<Series>,
) -> Result<Option<Value>> {
    let order = options.order.as_deref().unwrap_or("title");
    let kind = options.kind.as_deref().unwrap_or_default();
    let reading = options.reading == Some(1);
    let query = options
        .query
        .as_deref()
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    if !matches!(order, "title" | "author" | "added" | "read")
        || !matches!(kind, "" | "text" | "comic" | "pdf")
        || query.chars().count() > 512
        || options.reading.unwrap_or(0) > 1
    {
        return Err(Error::bad("请检查排序、筛选和关键词长度。"));
    }
    let entries = scan(db, uid, order, &query, series)?;
    // Small libraries can still filter and switch views without a round trip.
    if entries.len() <= SIZE {
        return Ok(None);
    }
    let index: HashMap<_, _> = entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.id.as_str(), i))
        .collect();
    // Only shared, accessible members may participate in grouping. Incomplete
    // paths can occur after an interrupted scan or a change to access rights.
    series.retain_mut(|s| {
        s.chapters.retain(|c| index.contains_key(c.book.as_str()));
        if s.preview
            .as_ref()
            .is_some_and(|id| !index.contains_key(id.as_str()))
        {
            s.preview = None
        }
        !s.chapters.is_empty()
    });
    let catalog = Catalog {
        entries: &entries,
        groups: series,
        index,
        search: Search::new(&query),
        reading: if reading {
            Some(reading_ids(db, uid)?)
        } else {
            None
        },
    };
    let mut works = catalog.works(kind, reading, !query.is_empty());
    let total = works.len();
    let no_hits = total == 0 && !query.is_empty() && (reading || !kind.is_empty());
    let available = if no_hits {
        catalog.works("", false, true).len()
    } else {
        0
    };
    let kept = if no_hits && available == 0 {
        catalog.works(kind, reading, false).len()
    } else {
        0
    };

    // Match Intl.Collator("zh-CN", {numeric:true,sensitivity:"base"}).
    // Resolve equal titles by the stable title/ID order of the old catalogue.
    let mut preferences = CollatorOptions::default();
    preferences.strength = Some(Strength::Primary);
    let names =
        Collator::try_new(locale!("zh-CN-u-kn").into(), preferences).map_err(Error::internal)?;
    works.sort_by(|a, b| {
        let x = a.representative;
        let y = b.representative;
        match order {
            "author" => x
                .author
                .is_empty()
                .cmp(&y.author.is_empty())
                .then_with(|| names.compare(&x.author, &y.author)),
            "added" => b.added.cmp(&a.added),
            "read" => y.last.cmp(&x.last),
            _ => std::cmp::Ordering::Equal,
        }
        .then_with(|| names.compare(&a.title, &b.title))
        .then_with(|| a.position.cmp(&b.position))
    });
    let page = options
        .anchor
        .as_deref()
        .and_then(|key| works.iter().position(|w| w.key == key))
        .map(|at| at / SIZE)
        .unwrap_or(page as usize)
        .min(total.saturating_sub(1) / SIZE);
    let mut names = HashMap::new();
    for w in &works {
        *names.entry(&w.title).or_insert(0) += 1;
    }
    db.execute_batch("CREATE TEMP TABLE volume_books(id TEXT PRIMARY KEY) WITHOUT ROWID")?;
    let mut add = db.prepare("INSERT OR IGNORE INTO volume_books VALUES(?)")?;
    let mut selected = HashSet::new();
    let mut rows = Vec::new();
    for w in works.iter().skip(page * SIZE).take(SIZE) {
        let mut row = json!({"key":w.key});
        if let Some(g) = w.series {
            let group = &series[g];
            selected.insert(g);
            for id in group.members() {
                add.execute([id])?;
            }
            if w.subset.len() != group.chapters.len() {
                row["subset"] = json!(w.subset);
            }
            if names[&w.title] > 1 {
                row["duplicate"] = json!(true);
            }
        } else {
            add.execute([&w.representative.id])?;
            if w.preview {
                row["preview"] = json!(true);
            }
        }
        rows.push(row);
    }
    let mut i = 0;
    series.retain(|_| {
        i += 1;
        selected.contains(&(i - 1))
    });
    Ok(Some(
        json!({"total":total,"page":page,"pageSize":SIZE,"rows":rows,"available":available,"kept":kept}),
    ))
}
