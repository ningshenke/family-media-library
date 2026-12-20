//! Work pages for the shared gallery and personal shelf. Sort a narrow index first. Only join
//! covers, page layouts and detailed reading records for the visible works.
//! Grouping happens *after* checking access, before counting and slicing.
use super::{CATALOG, ListOptions, effective_mark};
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

const AUTHOR_PAGE: usize = 40;

pub(super) fn authors(db: &Connection, uid: i64, page: u32, query: &str) -> Result<Value> {
    if query.chars().count() > 512 {
        return Err(Error::bad("作者关键词过长。"));
    }
    // Keep exact names distinct even if the search key folds two spellings.
    // Neither counts nor suggestions may include a hidden or private title.
    let mut q = db.prepare(&format!(
        "{CATALOG}
        SELECT DISTINCT json_extract(b.fields,'$.author') FROM catalog b WHERE {ACCESS}"
    ))?;
    let key = fold(query);
    let mut names = Vec::new();
    let mut rows = q.query([uid])?;
    while let Some(row) = rows.next()? {
        if let Some(name) = row.get::<_, Option<String>>(0)?
            && !name.is_empty()
            && (key.is_empty() || fold(&name).contains(&key))
        {
            names.push(name);
        }
    }
    let mut prefs = CollatorOptions::default();
    prefs.strength = Some(Strength::Primary);
    let collator =
        Collator::try_new(locale!("zh-CN-u-kn").into(), prefs).map_err(Error::internal)?;
    names.sort_unstable_by(|a, b| collator.compare(a, b).then_with(|| a.cmp(b)));
    let total = names.len();
    let page = (page as usize).min(total.saturating_sub(1) / AUTHOR_PAGE);
    let start = page * AUTHOR_PAGE;
    Ok(
        json!({"authors":&names[start..total.min(start+AUTHOR_PAGE)],"page":page,
        "pageSize":AUTHOR_PAGE,"total":total}),
    )
}

// The filter menu is opened much less often than a page is turned.
// Return distinct labels, never the books or the other accounts' shelves.
pub(super) fn facets(db: &Connection, uid: i64, options: &ListOptions) -> Result<Value> {
    let facet = options.facet.as_deref().unwrap_or("");
    let menu = facet == "menu";
    let query = options.query.as_deref().unwrap_or_default();
    if !matches!(facet, "" | "menu" | "author" | "group" | "series" | "tag")
        || query.chars().count() > 512
    {
        return Err(Error::bad("请检查书架筛选类别和关键词。"));
    }
    let all = facet.is_empty() || menu;
    let term = if all { String::new() } else { fold(query) };
    let keep = |name: &String| !name.is_empty() && (term.is_empty() || fold(name).contains(&term));
    // A search for authors does not need to parse every book's tag list.
    let column = |name: &str, enabled: bool| {
        if enabled {
            format!("json_extract(b.fields,'$.{name}')")
        } else {
            "NULL".to_owned()
        }
    };
    let mut q = db.prepare(&format!(
        "{CATALOG}
         SELECT {},{},{} FROM shelf s JOIN catalog b ON s.book=b.id WHERE s.user_id=?1 AND {ACCESS}",
        column("author",all || facet=="author"),
        column("series",all || matches!(facet,"series"|"group")),
        column("tags",all || matches!(facet,"tag"|"group")),
    ))?;
    let mut authors = std::collections::BTreeSet::new();
    let mut series = std::collections::BTreeSet::new();
    let mut tags = std::collections::BTreeSet::new();
    let mut rows = q.query([uid])?;
    while let Some(r) = rows.next()? {
        // For the initial menu stop after learning which controls need a
        // picker. Never send a partial list as though it were complete.
        if (!menu || authors.len() <= AUTHOR_PAGE)
            && let Some(name) = r.get::<_, Option<String>>(0)?.filter(keep)
        {
            authors.insert(name);
        }
        if !menu || series.len() + tags.len() <= AUTHOR_PAGE {
            if let Some(name) = r.get::<_, Option<String>>(1)?.filter(keep) {
                series.insert(name);
            }
            if let Some(raw) = r.get::<_, Option<String>>(2)? {
                tags.extend(
                    crate::metadata::decode::<Vec<String>>(raw)?
                        .into_iter()
                        .filter(keep),
                );
            }
        } else if authors.len() > AUTHOR_PAGE {
            break;
        }
    }
    // Preserve the original unpaginated response for existing clients.
    if facet.is_empty() {
        return Ok(json!({"authors":authors,"tags":tags,"series":series}));
    }
    if menu {
        let long_authors = authors.len() > AUTHOR_PAGE;
        let long_groups = series.len() + tags.len() > AUTHOR_PAGE;
        if long_authors {
            authors.clear();
        }
        if long_groups {
            series.clear();
            tags.clear();
        }
        return Ok(json!({"authors":authors,"tags":tags,"series":series,
            "longAuthors":long_authors,"longGroups":long_groups}));
    }
    // The type is part of the exact filter value. A tag and a series may
    // have the same name, and normalized spelling is only used for searching.
    let mut values = Vec::new();
    for (kind, items) in [("author", authors), ("series", series), ("tag", tags)] {
        values.extend(items.into_iter().map(|s| (kind, s)));
    }
    let names = Collator::try_new(locale!("zh-CN-u-kn").into(), CollatorOptions::default())
        .map_err(Error::internal)?;
    values.sort_unstable_by(|(ka, a), (kb, b)| {
        names
            .compare(a, b)
            .then_with(|| a.cmp(b))
            .then_with(|| ka.cmp(kb))
    });
    let total = values.len();
    let page = (options.facet_page.unwrap_or_default() as usize)
        .min(total.saturating_sub(1) / AUTHOR_PAGE);
    let items = values
        .into_iter()
        .skip(page * AUTHOR_PAGE)
        .take(AUTHOR_PAGE)
        .map(|(kind, name)| json!({"kind":kind,"name":name}))
        .collect::<Vec<_>>();
    Ok(json!({"items":items,"page":page,"pageSize":AUTHOR_PAGE,"total":total}))
}

struct Filter<'a> {
    personal: bool,
    group: &'a str,
    member: &'a str,
    author: &'a str,
    status: &'a str,
}

impl Filter<'_> {
    fn active(&self) -> bool {
        !self.member.is_empty()
            || !self.author.is_empty()
            || !self.status.is_empty()
            || !self.group.is_empty()
    }
    fn accepts(
        &self,
        author: &str,
        shelved: bool,
        page: Option<i64>,
        mark: Option<&str>,
        progress: Option<f64>,
    ) -> bool {
        if (!self.author.is_empty() && self.author != author)
            || (!self.member.is_empty() && (self.member == "on") != shelved)
        {
            return false;
        }
        if self.status.is_empty() {
            return true;
        }
        let effective = effective_mark(shelved, mark, progress, page);
        // Match comicReadingState: a book marked "want" can still be unread,
        // and an off-shelf checkpoint at the very start counts as reading.
        if self.personal || self.status == "want" {
            return effective == Some(self.status);
        }
        let state = if mark == Some("finished") || effective == Some("finished") {
            "finished"
        } else if page.is_some() || mark == Some("reading") {
            "reading"
        } else {
            "new"
        };
        self.status == state
    }
}

struct Entry {
    id: String,
    title: String,
    author: String,
    kind: &'static str,
    added: Option<i64>,
    joined: i64,
    last: Option<i64>,
    started: bool,
    shelved: bool,
    matches: bool,
    eligible: bool,
}

fn scan(
    db: &Connection,
    uid: i64,
    order: &str,
    query: &str,
    groups: &[Series],
    filter: &Filter<'_>,
) -> Result<Vec<Entry>> {
    // Do not parse or even project every metadata record on normal page turns.
    let fields = if !query.is_empty() || !filter.group.is_empty() {
        "json_extract(b.fields,'$.author'), json_extract(b.fields,'$.series'), json_extract(b.fields,'$.tags')"
    } else if order == "author" || !filter.author.is_empty() {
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
    let (shelf_join, arrival, joined) = if filter.personal {
        let join = if groups.is_empty() {
            "JOIN"
        } else {
            "LEFT JOIN"
        };
        (
            format!("{join} shelf s ON s.user_id=?1 AND s.book=b.id"),
            "s.added_at",
            "coalesce(s.rowid,0)",
        )
    } else {
        (String::new(), arrival, "0")
    };
    let preview = groups.iter().any(|s| s.preview.is_some());
    let status = !filter.status.is_empty();
    let (page, last, joins) = if history {
        (
            "p.page",
            "CASE WHEN v.opened_at IS NULL THEN p.updated_at ELSE MAX(v.opened_at,COALESCE(p.updated_at,0)) END",
            "LEFT JOIN progress p ON p.book=b.id AND p.user_id=?1
         LEFT JOIN book_last_opened v ON v.book=b.id AND v.user_id=?1",
        )
    } else if preview || status {
        (
            "p.page",
            "0",
            "LEFT JOIN progress p ON p.book=b.id AND p.user_id=?1",
        )
    } else {
        ("NULL", "0", "")
    };
    let shelved = if filter.personal {
        "s.book IS NOT NULL"
    } else if preview || !filter.member.is_empty() || status {
        "EXISTS(SELECT 1 FROM shelf WHERE user_id=?1 AND book=b.id)"
    } else {
        "0"
    };
    let (mark, fraction, marks) = if status {
        (
            "m.mark",
            progress_fraction!(),
            "LEFT JOIN shelf_marks m ON m.book=b.id AND m.user_id=?1
                LEFT JOIN reading_spans w ON w.book=b.id AND w.page=p.page",
        )
    } else {
        ("NULL", "NULL", "")
    };
    let mut q = db.prepare(&format!(
        "{CATALOG}
        SELECT b.id,b.title,b.format,{arrival},{page},{shelved},{last},{fields},{mark},{fraction},{joined}
        FROM catalog b {shelf_join} {joins} {marks}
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
        let series = r.get::<_, Option<String>>(8)?;
        let tags = r
            .get::<_, Option<String>>(9)?
            .map(crate::metadata::decode::<Vec<String>>)
            .transpose()?
            .unwrap_or_default();
        let grouped = filter.group.is_empty()
            || filter
                .group
                .strip_prefix("series:")
                .is_some_and(|name| series.as_deref() == Some(name))
            || filter
                .group
                .strip_prefix("tag:")
                .is_some_and(|name| tags.iter().any(|v| v == name));
        let matches = query.is_empty()
            || contains(&title)
            || contains(&author)
            || series.as_deref().is_some_and(contains)
            || tags.iter().any(|s| contains(s));
        let page: Option<i64> = r.get(4)?;
        let shelved = r.get(5)?;
        let eligible = grouped
            && filter.accepts(
                &author,
                shelved,
                page,
                r.get::<_, Option<String>>(10)?.as_deref(),
                r.get(11)?,
            );
        Ok(Entry {
            id: r.get(0)?,
            title,
            author,
            kind,
            added: r.get(3)?,
            joined: r.get(12)?,
            started: page.is_some(),
            shelved,
            eligible,
            last: r.get(6)?,
            matches,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn fold(s: &str) -> String {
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
    search: Search,
    personal: bool,
}
impl<'a> Catalog<'a> {
    fn works(&self, kind: &str, filtered: bool, search: bool) -> Vec<Work<'a>> {
        let mut result = Vec::new();
        let mut grouped = HashSet::new();
        let mut previews = HashSet::new();
        let eligible = |e: &Entry| (!self.personal || e.shelved) && (!filtered || e.eligible);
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
                added = added.max(e.added.unwrap_or_default());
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
                added: e.added.unwrap_or_default(),
                series: None,
                subset: Vec::new(),
                preview,
            });
        }
        result
    }
}

// Shelf order belongs to files. The first eligible file in that order
// determines a series' position, even if another issue was opened last.
fn order_shelf(entries: &mut [Entry], order: &str, desc: bool) -> Result<()> {
    let names = Collator::try_new(locale!("zh-CN-u-kn").into(), CollatorOptions::default())
        .map_err(Error::internal)?;
    let directed = |order: std::cmp::Ordering| if desc { order.reverse() } else { order };
    entries.sort_by(|a, b| {
        let title = || {
            names
                .compare(&a.title, &b.title)
                .then_with(|| a.id.cmp(&b.id))
        };
        match order {
            "author" => a
                .author
                .is_empty()
                .cmp(&b.author.is_empty())
                .then_with(|| directed(names.compare(&a.author, &b.author).then_with(title))),
            "title" => directed(title()),
            // Missing timestamps sort last in either direction, including shelves
            // migrated from before join times were recorded.
            "read" => a
                .last
                .is_none()
                .cmp(&b.last.is_none())
                .then_with(|| directed(a.last.cmp(&b.last)))
                .then_with(title),
            _ => a
                .added
                .is_none()
                .cmp(&b.added.is_none())
                .then_with(|| directed((a.added, a.joined).cmp(&(b.added, b.joined))))
                .then_with(title),
        }
    });
    Ok(())
}

pub(super) fn select(
    db: &Connection,
    uid: i64,
    options: &ListOptions,
    page: u32,
    series: &mut Vec<Series>,
) -> Result<Option<Value>> {
    let personal = options.view.as_deref() == Some("home");
    let direction = options.direction.as_deref().unwrap_or("default");
    let order = options
        .order
        .as_deref()
        .unwrap_or(if personal { "added" } else { "title" });
    let desc = direction == "desc" || (direction == "default" && matches!(order, "added" | "read"));
    let kind = options.kind.as_deref().unwrap_or_default();
    let inspect = options.inspect == Some(1);
    let filter = Filter {
        personal,
        group: options.group.as_deref().unwrap_or_default(),
        member: options.member.as_deref().unwrap_or_default(),
        author: options.author.as_deref().unwrap_or_default(),
        status: options
            .status
            .as_deref()
            .unwrap_or(if options.reading == Some(1) {
                "reading"
            } else {
                ""
            }),
    };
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
        || options.inspect.unwrap_or(0) > 1
        || options.picking.unwrap_or(0) > 1
        || (inspect && options.picking == Some(1))
        || filter.author.chars().count() > 500
        || !matches!(direction, "default" | "asc" | "desc")
        || (!personal && (!filter.group.is_empty() || direction != "default"))
        || (personal && (!filter.member.is_empty() || filter.status == "new" || inspect))
        || (!filter.group.is_empty()
            && !filter
                .group
                .strip_prefix("tag:")
                .or_else(|| filter.group.strip_prefix("series:"))
                .is_some_and(|s| !s.is_empty() && s.chars().count() <= 500))
        || !matches!(filter.member, "" | "on" | "off")
        || !matches!(filter.status, "" | "reading" | "finished" | "want" | "new")
        || (options.reading == Some(1) && filter.status != "reading")
    {
        return Err(Error::bad("请检查排序、筛选和关键词长度。"));
    }
    let mut entries = scan(
        db,
        uid,
        if inspect { "title" } else { order },
        &query,
        series,
        &filter,
    )?;
    // Small libraries can still filter and switch views without a round trip.
    let continuing = options.picking == Some(1) && options.revision.is_some();
    if !inspect
        && !continuing
        && (entries.len() <= SIZE
            || (personal && entries.iter().filter(|e| e.shelved).count() <= SIZE))
    {
        return Ok(None);
    }
    if personal {
        order_shelf(&mut entries, order, desc)?;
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
        personal,
    };
    let mut works = catalog.works(kind, true, !query.is_empty());
    let total = works.len();
    let no_hits = total == 0 && !query.is_empty() && (filter.active() || !kind.is_empty());
    let available = if no_hits {
        catalog.works("", false, true).len()
    } else {
        0
    };
    if inspect {
        return Ok(Some(json!({"total":total,"available":available})));
    }
    let kept = if no_hits && available == 0 {
        catalog.works(kind, true, false).len()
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
        if personal {
            let position = a.position.cmp(&b.position);
            if order != "title" {
                return position;
            }
            let by_title = names.compare(&a.title, &b.title).then(position);
            return if desc { by_title.reverse() } else { by_title };
        }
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
    let home = options.shelf_mode.as_deref();
    let covers = home == Some("covers");
    let mut batch = super::ShelfBatch::new(options.preview.unwrap_or_default());
    let present: HashSet<String> = if covers {
        db.prepare("SELECT id FROM home_books")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?
    } else {
        HashSet::new()
    };
    let mut add = if home.is_some() {
        db.prepare("INSERT OR IGNORE INTO home_books VALUES(?)")?
    } else {
        db.execute_batch("CREATE TEMP TABLE volume_books(id TEXT PRIMARY KEY) WITHOUT ROWID")?;
        db.prepare("INSERT OR IGNORE INTO volume_books VALUES(?)")?
    };
    let mut selected = HashSet::new();
    let mut rows = Vec::new();
    let visible = if covers {
        &works[..]
    } else {
        &works[page * SIZE..((page + 1) * SIZE).min(total)]
    };
    for w in visible {
        if covers && !batch.retain(w.series.is_some() || present.contains(&w.representative.id)) {
            continue;
        }
        let mut row = json!({"key":w.key});
        if let Some(g) = w.series {
            let group = &series[g];
            selected.insert(g);
            // Home seeded every series before selecting the visible shelf.
            // Only a standalone page still needs the group's membership.
            if home.is_none() {
                for id in group.members() {
                    add.execute([id])?;
                }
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
    if let Some(mode) = home {
        return Ok(Some(json!({"mode":mode, "total":total, "pageSize":SIZE,
            "page":if covers {0} else {page}, "rows":rows, "gaps":batch.gaps})));
    }
    let mut result = json!({"filters":true,"personal":personal,"total":total,"page":page,"pageSize":SIZE,"rows":rows,"available":available,"kept":kept});
    if options.picking == Some(1) {
        let index = super::picks::Index::load(db, uid, personal, options.revision.as_deref())?;
        let mut matches = Vec::new();
        for work in &works {
            if let Some(g) = work.series {
                matches.extend(
                    work.subset
                        .iter()
                        .map(|&i| series[g].chapters[i].book.as_str()),
                );
            } else {
                matches.push(work.representative.id.as_str());
            }
        }
        result["pick"] = index.page(db, matches.into_iter())?;
    }
    let mut i = 0;
    series.retain(|_| {
        i += 1;
        selected.contains(&(i - 1))
    });
    Ok(Some(result))
}
