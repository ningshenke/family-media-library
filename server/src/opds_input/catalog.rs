use crate::db::{Error, Result};
use roxmltree::{Document, Node, ParsingOptions};
use serde_json::Value;

const ACQUIRE: &str = "http://opds-spec.org/acquisition";
#[derive(Clone, Default)]
pub struct Link {
    pub href: String,
    pub mime: String,
    pub title: String,
    rel: String,
}
#[derive(Default)]
pub struct Entry {
    pub title: String,
    pub author: String,
    pub description: String,
    pub id: String,
    pub links: Vec<Link>,
}
#[derive(Default)]
pub struct Page {
    pub title: String,
    pub nav: Vec<Link>,
    pub entries: Vec<Entry>,
    pub next: Option<Link>,
    pub search: Option<Link>,
}
pub fn extension(mime: &str) -> Option<&'static str> {
    match mime.split(';').next()?.trim().to_ascii_lowercase().as_str() {
        "application/epub+zip" => Some("epub"),
        "text/plain" => Some("txt"),
        "application/pdf" => Some("pdf"),
        "application/x-mobipocket-ebook" => Some("mobi"),
        "application/vnd.amazon.mobi8-ebook" => Some("azw3"),
        "application/vnd.comicbook+zip" | "application/x-cbz" => Some("cbz"),
        "application/zip" => Some("zip"),
        _ => None,
    }
}
fn has(link: &Link, rel: &str) -> bool {
    link.rel.split_whitespace().any(|s| s == rel)
}
fn file(l: &Link) -> bool {
    (has(l, ACQUIRE) || has(l, "http://opds-spec.org/acquisition/open-access"))
        && extension(&l.mime).is_some()
}
fn is_feed(l: &Link) -> bool {
    l.mime.contains("atom+xml")
        || l.mime.contains("opds+json")
        || l.mime.contains("opds-publication+json")
}
fn add(page: &mut Page, mut entry: Entry) {
    if entry.title.trim().is_empty() {
        return;
    }
    if entry.links.iter().any(file) {
        entry.links.retain(file);
        page.entries.push(entry);
    } else if let Some(mut link) = entry.links.into_iter().find(is_feed) {
        link.title = entry.title;
        page.nav.push(link);
    }
}
fn top(page: &mut Page, links: Vec<Link>) {
    for link in links {
        if has(&link, "next") {
            page.next = Some(link)
        } else if has(&link, "search") {
            page.search = Some(link)
        }
    }
}
fn children<'a, 'd>(n: Node<'a, 'd>, tag: &'static str) -> impl Iterator<Item = Node<'a, 'd>> {
    n.children()
        .filter(move |v| v.is_element() && v.tag_name().name() == tag)
}
fn plain(n: Node<'_, '_>) -> String {
    n.descendants()
        .filter(|v| v.is_text())
        .filter_map(|v| v.text())
        .collect::<String>()
        .trim()
        .to_owned()
}
fn field(n: Node<'_, '_>, tag: &'static str) -> String {
    children(n, tag).next().map(plain).unwrap_or_default()
}
fn attr(n: Node<'_, '_>, tag: &str) -> String {
    n.attribute(tag).unwrap_or("").into()
}
fn atom_links(n: Node<'_, '_>) -> Vec<Link> {
    children(n, "link")
        .map(|l| Link {
            href: attr(l, "href"),
            mime: attr(l, "type"),
            title: attr(l, "title"),
            rel: attr(l, "rel"),
        })
        .collect()
}
fn xml(raw: &str) -> Result<Document<'_>> {
    Document::parse_with_options(
        raw,
        ParsingOptions {
            nodes_limit: 65000,
            ..Default::default()
        },
    )
    .map_err(|_| Error::bad("来源返回无效或过大的 XML"))
}
fn atom(raw: &str) -> Result<Page> {
    let doc = xml(raw)?;
    let root = doc.root_element();
    if !matches!(root.tag_name().name(), "feed" | "entry") {
        return Err(Error::bad("需要 OPDS Atom 目录"));
    }
    let mut page = Page {
        title: field(root, "title"),
        ..Page::default()
    };
    top(&mut page, atom_links(root));
    for n in std::iter::once(root)
        .filter(|n| n.tag_name().name() == "entry")
        .chain(children(root, "entry"))
    {
        let mut description = field(n, "summary");
        if description.is_empty() {
            description = field(n, "content")
        }
        add(
            &mut page,
            Entry {
                title: field(n, "title"),
                id: field(n, "id"),
                author: children(n, "author")
                    .map(|a| field(a, "name"))
                    .collect::<Vec<_>>()
                    .join("、"),
                description,
                links: atom_links(n),
            },
        );
    }
    Ok(page)
}
fn strval(v: &Value) -> String {
    v.as_str()
        .map(str::to_owned)
        .or_else(|| {
            v.as_object()
                .and_then(|o| o.values().find_map(Value::as_str))
                .map(str::to_owned)
        })
        .unwrap_or_default()
}
fn items(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array()
        .into_iter()
        .flatten()
        .chain(std::iter::once(v).filter(|v| !v.is_null() && !v.is_array()))
}
fn json_links(v: &Value) -> Vec<Link> {
    items(v)
        .map(|l| Link {
            href: strval(&l["href"]),
            title: strval(&l["title"]),
            mime: strval(&l["type"]),
            rel: items(&l["rel"])
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" "),
        })
        .collect()
}
fn publication(page: &mut Page, b: &Value) {
    let m = &b["metadata"];
    let author = items(&m["author"])
        .map(|a| {
            if a.is_object() {
                strval(&a["name"])
            } else {
                strval(a)
            }
        })
        .collect::<Vec<_>>()
        .join("、");
    add(
        page,
        Entry {
            id: strval(&m["identifier"]),
            title: strval(&m["title"]),
            description: strval(&m["description"]),
            author,
            links: json_links(&b["links"]),
        },
    );
}
pub fn parse(raw: &str) -> Result<Page> {
    let raw = raw.trim_start_matches('\u{feff}').trim_start();
    if !raw.starts_with('{') {
        return atom(raw);
    }
    let v: Value = serde_json::from_str(raw).map_err(|_| Error::bad("来源返回无效的 OPDS JSON"))?;
    let title = strval(&v["metadata"]["title"]);
    if title.is_empty() {
        return Err(Error::bad("OPDS 目录缺少标题"));
    }
    let mut page = Page {
        title,
        ..Page::default()
    };
    top(&mut page, json_links(&v["links"]));
    for group in std::iter::once(&v).chain(items(&v["groups"])) {
        page.nav.extend(json_links(&group["navigation"]));
        for b in items(&group["publications"]) {
            publication(&mut page, b)
        }
    }
    if v["publications"].is_null() && v["navigation"].is_null() && v["groups"].is_null() {
        publication(&mut page, &v)
    }
    Ok(page)
}
pub fn template(raw: &str) -> Result<String> {
    let doc = xml(raw)?;
    children(doc.root_element(), "Url")
        .find(|n| {
            is_feed(&Link {
                mime: attr(*n, "type"),
                ..Default::default()
            }) && n
                .attribute("method")
                .unwrap_or("GET")
                .eq_ignore_ascii_case("GET")
        })
        .and_then(|n| n.attribute("template"))
        .map(str::to_owned)
        .ok_or_else(|| Error::bad("来源没有支持的 OpenSearch GET 模板"))
}
pub fn expand(template: &str, query: &str) -> Result<String> {
    use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
    let q = utf8_percent_encode(query, NON_ALPHANUMERIC).to_string();
    let mut s = template
        .replace("{searchTerms}", &q)
        .replace("{searchTerms?}", &q)
        .replace("{count}", "50")
        .replace("{count?}", "50")
        .replace("{startIndex?}", "1")
        .replace("{startPage?}", "1");
    while let Some(start) = s.find('{') {
        let end = s[start..]
            .find('}')
            .map(|i| start + i)
            .ok_or_else(|| Error::bad("来源的搜索模板不完整"))?;
        if !s[start..end].ends_with('?') {
            return Err(Error::bad("来源搜索模板含有不支持的必填参数"));
        }
        s.replace_range(start..=end, "");
    }
    Ok(s)
}
