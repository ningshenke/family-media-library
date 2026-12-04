use crate::{
    db::{Error, Result},
    format::{self, Archive, Book, Page, find},
};
use roxmltree::Node;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub path: String,
    pub title: String,
    pub first_page: usize,
    pub starts: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub viewport: Option<[f64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media: Option<&'static str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub fixed: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub visual: bool,
}

#[derive(Serialize)]
pub struct SpreadRule {
    policy: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    side: Option<&'static str>,
}

fn spread_policy(value: &str) -> Option<&'static str> {
    match value {
        "auto" => Some("auto"),
        "none" => Some("none"),
        "landscape" => Some("landscape"),
        "both" | "portrait" => Some("both"),
        _ => None,
    }
}

pub struct Package {
    pub fonts: std::collections::BTreeMap<String, crate::epub_fonts::FontKey>,
    pub spreads: Vec<SpreadRule>,
    pub assets: HashMap<String, &'static str>,
    pub sections: Vec<Section>,
    pub rtl: bool,
    pub image_only: bool,
}

fn media_type(declared: &str, path: &str) -> Option<&'static str> {
    match declared {
        "application/xhtml+xml" | "text/html" => Some("text/html; charset=utf-8"),
        "text/css" => Some("text/css; charset=utf-8"),
        "image/svg+xml" => Some("image/svg+xml"),
        "image/png" => Some("image/png"),
        "image/jpeg" => Some("image/jpeg"),
        "image/gif" => Some("image/gif"),
        "image/webp" => Some("image/webp"),
        "image/avif" => Some("image/avif"),
        "font/woff2" => Some("font/woff2"),
        "font/woff" | "application/font-woff" => Some("font/woff"),
        "font/otf" | "application/vnd.ms-opentype" => Some("font/otf"),
        "font/ttf" | "application/x-font-truetype" => Some("font/ttf"),
        "" if path.ends_with(".xhtml") || path.ends_with(".html") => {
            Some("text/html; charset=utf-8")
        }
        _ => None,
    }
}

fn size(a: &str, b: &str) -> Option<[f64; 2]> {
    let values = [a.trim().parse::<f64>().ok()?, b.trim().parse::<f64>().ok()?];
    values
        .iter()
        .all(|v| v.is_finite() && (1.0..=65535.0).contains(v))
        .then_some(values)
}
fn viewport(root: Node) -> Option<[f64; 2]> {
    if root.tag_name().name() == "svg" {
        if let Some(boxes) = root.attribute("viewBox") {
            let v: Vec<_> = boxes
                .split(|c: char| c.is_ascii_whitespace() || c == ',')
                .filter(|s| !s.is_empty())
                .collect();
            if v.len() == 4 {
                return size(v[2], v[3]);
            }
        }
        return size(
            root.attribute("width")?.trim_end_matches("px"),
            root.attribute("height")?.trim_end_matches("px"),
        );
    }
    let head = find(root, "head")?;
    let content = head
        .children()
        .find(|n| {
            n.has_tag_name("meta")
                && n.attribute("name")
                    .is_some_and(|v| v.eq_ignore_ascii_case("viewport"))
        })?
        .attribute("content")?;
    let mut width = None;
    let mut height = None;
    for pair in content.split([',', ';']) {
        if let Some((k, v)) = pair.split_once('=') {
            match k.trim().to_ascii_lowercase().as_str() {
                "width" => width = Some(v),
                "height" => height = Some(v),
                _ => {}
            }
        }
    }
    size(width?, height?)
}

fn has_graphic(body: Node, path: &str, assets: &HashMap<String, &'static str>) -> bool {
    let base = path.rsplit_once('/').map_or("", |s| s.0);
    body.descendants().filter(Node::is_element).any(|n| {
        let href = match n.tag_name().name() {
            "img" => n.attribute("src"),
            "image" => n
                .attribute("href")
                .or_else(|| n.attribute(("http://www.w3.org/1999/xlink", "href"))),
            "path" | "rect" | "circle" | "ellipse" | "line" | "polyline" | "polygon" | "text"
                if n.tag_name().namespace() == Some("http://www.w3.org/2000/svg") =>
            {
                return true;
            }
            _ => None,
        };
        href.and_then(|s| format::resolve(base, s).ok())
            .and_then(|p| assets.get(&p))
            .is_some_and(|m| m.starts_with("image/"))
    })
}

pub fn index(zip: &mut Archive, book: &mut Book) -> Result<Package> {
    if zip.len() > 8192 {
        return Err(Error::bad("EPUB 文件条目过多"));
    }
    let mut budget = 64 * 1024 * 1024;
    let container = format::entry(zip, "META-INF/container.xml", &mut budget)?;
    let container = format::xml(&container)?;
    let opf = find(container.root(), "rootfile")
        .and_then(|n| n.attribute("full-path"))
        .ok_or_else(|| Error::bad("EPUB 缺少出版物入口"))?;
    let base = opf.rsplit_once('/').map_or("", |s| s.0);
    let package = format::entry(zip, opf, &mut budget)?;
    let doc = format::xml(&package)?;
    if let Some(title) = find(doc.root(), "metadata")
        .and_then(|n| find(n, "title"))
        .and_then(|n| n.text())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        book.title = title.chars().take(500).collect();
    }
    if let Some(metadata) = find(doc.root(), "metadata") {
        book.metadata = format::epub_metadata(metadata);
    }

    let mut assets = HashMap::new();
    let mut items = HashMap::new();
    let mut nav = None;
    let mut ncx = None;
    let manifest =
        format::find(doc.root(), "manifest").ok_or_else(|| Error::bad("EPUB 缺少资源清单"))?;
    for item in manifest.children().filter(|n| n.is_element()) {
        let (Some(item_id), Some(href)) = (item.attribute("id"), item.attribute("href")) else {
            continue;
        };
        let Ok(path) = format::resolve(base, href) else {
            continue;
        };
        if item
            .attribute("properties")
            .unwrap_or("")
            .split_ascii_whitespace()
            .any(|p| p == "nav")
        {
            nav = Some(path.clone())
        }
        if item.attribute("media-type") == Some("application/x-dtbncx+xml") {
            ncx = Some(path.clone())
        }
        items.insert(item_id, path.clone());
        if let Some(mime) = media_type(item.attribute("media-type").unwrap_or(""), &path) {
            assets.insert(path.clone(), mime);
        }
    }

    let fixed = doc.descendants().any(|n| {
        n.has_tag_name("meta")
            && n.attribute("property") == Some("rendition:layout")
            && n.text().is_some_and(|s| s.trim() == "pre-paginated")
    });
    let spine = find(doc.root(), "spine").ok_or_else(|| Error::bad("EPUB 缺少阅读顺序"))?;
    let paths = spine
        .children()
        .filter_map(|n| items.get(n.attribute("idref")?).map(String::as_str))
        .collect();
    let mut navigation = crate::publication_nav::Navigation::read(zip, nav, ncx, &paths, &assets);
    let mut sections = Vec::new();
    let default_spread = find(doc.root(), "metadata")
        .and_then(|metadata| {
            metadata
                .children()
                .filter(|n| {
                    n.has_tag_name("meta")
                        && n.attribute("refines").is_none()
                        && n.attribute("property") == Some("rendition:spread")
                })
                .find_map(|n| spread_policy(n.text()?.trim()))
        })
        .unwrap_or("auto");
    let mut spreads = Vec::new();
    let mut any_graphic = false;
    for item in spine.children().filter(|n| n.has_tag_name("itemref")) {
        let path = item
            .attribute("idref")
            .and_then(|id| items.get(id))
            .ok_or_else(|| Error::bad("EPUB 章节引用缺失"))?;
        let mime = assets.get(path).copied();
        let image = mime.filter(|s| s.starts_with("image/"));
        let mut title = format!("第 {} 节", sections.len() + 1);
        let first_page = book.pages.len();
        let mut dimensions = None;
        if image.is_some() && image != Some("image/svg+xml") {
            if zip.by_name(path).is_err() {
                return Err(Error::bad("EPUB 缺少图页"));
            }
            any_graphic = true;
        } else {
            let raw = format::entry(zip, path, &mut budget)?;
            let chapter = format::xml(&raw)?;
            let root = chapter.root_element();
            dimensions = viewport(root);
            if let Some(label) = ["h1", "h2", "h3", "title"]
                .into_iter()
                .find_map(|tag| find(root, tag))
                .map(|n| {
                    n.descendants()
                        .filter(Node::is_text)
                        .filter_map(|c| c.text())
                        .collect::<String>()
                })
                .filter(|s| !s.trim().is_empty())
            {
                title = label.chars().take(180).collect();
            }
            if image == Some("image/svg+xml") {
                if root.tag_name().name() != "svg" {
                    return Err(Error::bad("EPUB 矢量图页无效"));
                }
                any_graphic |= has_graphic(root, path, &assets);
            } else {
                let body =
                    find(root, "body").ok_or_else(|| Error::bad("EPUB 章节缺少 XHTML 正文"))?;
                let mut text = String::new();
                navigation.index_section(body, &mut text, path, &title, book)?;
                any_graphic |= has_graphic(body, path, &assets);
                assets
                    .entry(path.clone())
                    .or_insert("text/html; charset=utf-8");
            }
        }
        let mut compact = 0;
        let starts = book.pages[first_page..]
            .iter()
            .map(|page| {
                let start = compact;
                compact += page.body.chars().filter(|c| !c.is_whitespace()).count();
                start
            })
            .collect();
        let mut fixed = fixed || image.is_some();
        let mut rule = SpreadRule {
            policy: default_spread,
            side: None,
        };
        for p in item
            .attribute("properties")
            .unwrap_or("")
            .split_ascii_whitespace()
        {
            match p {
                "rendition:layout-pre-paginated" => fixed = true,
                "rendition:layout-reflowable" => fixed = false,
                "page-spread-left" | "rendition:page-spread-left" => rule.side = Some("left"),
                "page-spread-right" | "rendition:page-spread-right" => rule.side = Some("right"),
                "rendition:page-spread-center" | "spread-none" => rule.side = Some("center"),
                _ => {
                    if let Some(value) = p.strip_prefix("rendition:spread-").and_then(spread_policy)
                    {
                        rule.policy = value;
                    }
                }
            }
        }
        spreads.push(rule);
        sections.push(Section {
            path: path.clone(),
            title,
            first_page,
            starts,
            viewport: dimensions,
            media: image,
            fixed,
            visual: false,
        });
    }
    let image_only = book.pages.is_empty() && any_graphic;
    // Allocate graphical locators after all historical text pages so old anchors keep their identity.
    let visual_layout = any_graphic
        && sections
            .iter()
            .any(|s| s.starts.is_empty() && (image_only || s.fixed));
    if visual_layout {
        for section in sections
            .iter_mut()
            .filter(|s| s.starts.is_empty() && (image_only || s.fixed))
        {
            section.visual = true;
            section.first_page = book.pages.len();
            section.starts.push(0);
            book.pages.push(Page {
                heading: Some(section.title.clone()),
                body: String::new(),
            });
        }
    }
    if visual_layout {
        book.publication_order = sections
            .iter()
            .flat_map(|s| s.first_page..s.first_page + s.starts.len())
            .collect();
    }
    book.publication_nav = navigation.finish(book.pages.len());
    Ok(Package {
        fonts: crate::epub_fonts::declared(zip, doc.root_element(), &assets),
        spreads,
        assets,
        sections,
        image_only,
        rtl: spine.attribute("page-progression-direction") == Some("rtl"),
    })
}

pub fn image_publication(db: &rusqlite::Connection, id: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM epub_layouts WHERE book=? AND page_order!='[]')",
        [id],
        |r| r.get(0),
    )?)
}

pub fn store_layout(
    tx: &rusqlite::Transaction,
    id: &str,
    pages: &[Page],
    order: &[usize],
) -> Result<()> {
    let added = tx.execute(
        "INSERT INTO epub_layouts(book,page_order) VALUES(?,?) ON CONFLICT(book) DO NOTHING",
        rusqlite::params![id, serde_json::to_string(order).map_err(Error::internal)?],
    )?;
    if added == 0 || order.is_empty() {
        return Ok(());
    }
    let old = tx.query_row("SELECT pages FROM books WHERE id=?", [id], |r| {
        r.get::<_, u32>(0)
    })? as usize;
    if old != pages.len() {
        if old > pages.len() || !pages[old..].iter().all(|p| p.body.is_empty()) {
            return Err(Error::conflict("原书与旧版索引不一致"));
        }
        let mut previous =
            tx.prepare("SELECT number,body FROM pages WHERE book=? ORDER BY number")?;
        let mut rows = previous.query([id])?;
        for (i, p) in pages[..old].iter().enumerate() {
            let row = rows
                .next()?
                .ok_or_else(|| Error::conflict("旧书缺少文字页"))?;
            if row.get::<_, u32>(0)? as usize != i || row.get::<_, String>(1)? != p.body {
                return Err(Error::conflict("原书文字与旧版索引不一致"));
            }
        }
        for (number, page) in pages.iter().enumerate().skip(old) {
            tx.execute(
                "INSERT INTO pages VALUES(?,?,?,?)",
                rusqlite::params![id, number as i64, page.heading, page.body],
            )?;
            tx.execute(
                "INSERT INTO reading_spans(book,page,units) VALUES(?,?,1)",
                rusqlite::params![id, number as i64],
            )?;
        }
        tx.execute(
            "UPDATE books SET pages=? WHERE id=?",
            rusqlite::params![pages.len() as i64, id],
        )?;
    }
    // Reading percentages follow the publisher's order even when stable page numbers differ.
    let total: i64 = pages
        .iter()
        .map(|p| p.body.chars().count().max(1) as i64)
        .sum();
    let mut update =
        tx.prepare("UPDATE reading_spans SET start_units=?,total=? WHERE book=? AND page=?")?;
    let mut start = 0;
    for &page in order {
        update.execute(rusqlite::params![start, total, id, page as i64])?;
        start += pages[page].body.chars().count().max(1) as i64;
    }
    Ok(())
}
