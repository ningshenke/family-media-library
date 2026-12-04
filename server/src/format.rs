use crate::db::{Error, Result};
use encoding_rs::{GB18030, UTF_16BE, UTF_16LE};
use roxmltree::{Document, Node, ParsingOptions};
use std::{
    collections::HashMap,
    io::{Cursor, Read},
    path::Path,
};
use zip::ZipArchive;

pub const FILE_LIMIT: usize = 32 * 1024 * 1024;
pub const PDF_LIMIT: usize = 128 * 1024 * 1024;
pub fn file_limit(name: &str) -> usize {
    if format(name) == Some("cbz") {
        return crate::comic::ARCHIVE_LIMIT;
    }
    if matches!(format(name), Some("pdf" | "kindle")) {
        PDF_LIMIT
    } else {
        FILE_LIMIT
    }
}
const ENTRY_LIMIT: usize = 8 * 1024 * 1024;
const PAGE_CHARS: usize = 500;

pub struct Page {
    pub heading: Option<String>,
    pub body: String,
}
#[derive(Default)]
pub struct Book {
    pub publication_order: Vec<usize>,
    pub publication_nav: Vec<crate::publication_nav::TocEntry>,
    pub kindle: Option<Vec<u8>>,
    pub metadata: serde_json::Map<String, serde_json::Value>,
    pub comic: Vec<crate::comic::Image>,
    pub pdf: Option<crate::pdf::Index>,
    pub title: String,
    pub pages: Vec<Page>,
}
impl Book {
    pub(crate) fn section(&mut self, heading: &str, body: &str) -> Result<()> {
        let mut text = String::new();
        let mut len = 0;
        let mut label = Some(heading.chars().take(180).collect());
        for line in body.lines().map(str::trim).filter(|s| !s.is_empty()) {
            if len > 0 && (len + line.chars().take(PAGE_CHARS).count() > PAGE_CHARS) {
                self.pages.push(Page {
                    heading: label.take(),
                    body: std::mem::take(&mut text),
                });
                len = 0;
            }
            if !text.is_empty() {
                text.push('\n');
            }
            for c in line.chars() {
                if len == PAGE_CHARS {
                    self.pages.push(Page {
                        heading: label.take(),
                        body: std::mem::take(&mut text),
                    });
                    len = 0;
                }
                text.push(c);
                len += 1;
            }
        }
        if !text.is_empty() {
            self.pages.push(Page {
                heading: label,
                body: text,
            });
        }
        if self.pages.len() > 120_000 {
            return Err(Error::bad("正文分页数量超出限制"));
        }
        Ok(())
    }
}

pub fn format(name: &str) -> Option<&'static str> {
    match Path::new(name)
        .extension()?
        .to_str()?
        .to_ascii_lowercase()
        .as_str()
    {
        "txt" => Some("txt"),
        "epub" => Some("epub"),
        "mobi" | "azw" | "azw3" => Some("kindle"),
        "pdf" => Some("pdf"),
        "cbz" | "zip" => Some("cbz"),
        _ => None,
    }
}
pub fn parse(name: &str, bytes: &[u8]) -> Result<Book> {
    if bytes.len() > file_limit(name) {
        return Err(Error::bad("书籍超过该格式的大小上限"));
    }
    let mut book = Book {
        publication_order: vec![],
        publication_nav: vec![],
        kindle: None,
        metadata: Default::default(),
        pdf: None,
        comic: Vec::new(),
        title: Path::new(name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(name)
            .to_owned(),
        pages: Vec::new(),
    };
    match format(name) {
        Some("txt") => txt(&mut book, bytes)?,
        Some("pdf") => crate::pdf::extract(bytes, &mut book)?,
        Some("epub") => epub(&mut book, bytes)?,
        Some("kindle") => {
            let rendition = crate::kindle::convert(bytes)?;
            epub(&mut book, &rendition)?;
            book.kindle = Some(rendition);
        }
        _ => return Err(Error::bad("请选择 TXT、EPUB、无 DRM Kindle 或 PDF")),
    }
    if book.pages.is_empty() {
        return Err(Error::bad("没有可阅读的文本正文"));
    }
    Ok(book)
}
fn heading(s: &str) -> bool {
    let s = s.trim();
    if s.chars().count() > 64 {
        return false;
    }
    s.strip_prefix('第')
        .is_some_and(|tail| tail.chars().take(12).any(|c| "章回节卷部篇".contains(c)))
        || s.to_ascii_lowercase().starts_with("chapter ")
        || matches!(s, "序" | "序章" | "楔子" | "尾声" | "后记")
}
pub(crate) fn decode_txt(bytes: &[u8]) -> Result<std::borrow::Cow<'_, str>> {
    let decoded = if let Some(bytes) = bytes.strip_prefix(&[0xff, 0xfe]) {
        UTF_16LE.decode_without_bom_handling_and_without_replacement(bytes)
    } else if let Some(bytes) = bytes.strip_prefix(&[0xfe, 0xff]) {
        UTF_16BE.decode_without_bom_handling_and_without_replacement(bytes)
    } else if let Ok(text) =
        std::str::from_utf8(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes))
    {
        Some(text.into())
    } else {
        GB18030.decode_without_bom_handling_and_without_replacement(bytes)
    }
    .ok_or_else(|| Error::bad("无法识别 TXT 编码"))?;
    if decoded.contains('\0') {
        return Err(Error::bad("TXT 包含二进制内容"));
    }
    Ok(decoded)
}
fn txt(book: &mut Book, bytes: &[u8]) -> Result<()> {
    let decoded = decode_txt(bytes)?;
    let mut title = "正文";
    let mut body = String::new();
    for line in decoded
        .split(['\r', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if heading(line) {
            book.section(title, &body)?;
            body.clear();
            title = line;
        }
        body.push_str(line);
        body.push('\n');
    }
    book.section(title, &body)
}

pub(crate) type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;
pub(crate) fn entry(zip: &mut Archive, path: &str, budget: &mut usize) -> Result<String> {
    let file = zip
        .by_name(path)
        .map_err(|_| Error::bad("EPUB 缺少清单或章节文件"))?;
    let limit = ENTRY_LIMIT.min(*budget);
    if file.size() > limit as u64 {
        return Err(Error::bad("EPUB 正文展开超过限制"));
    }
    let mut data = Vec::new();
    file.take((limit + 1) as u64)
        .read_to_end(&mut data)
        .map_err(|_| Error::bad("EPUB 条目损坏"))?;
    if data.len() > limit {
        return Err(Error::bad("EPUB 正文展开超过限制"));
    }
    *budget -= data.len();
    String::from_utf8(data).map_err(|_| Error::bad("本版支持 UTF-8 EPUB 正文"))
}
pub(crate) fn xml(text: &str) -> Result<Document<'_>> {
    // EPUB 2 commonly names the XHTML or NCX DTD in its prolog. The external
    // identifier is inert: no resolver is installed, and internal subsets are disallowed.
    let simple_doctype = text
        .split_once("<!DOCTYPE")
        .and_then(|(_, tail)| tail.split_once('>'))
        .is_some_and(|(declaration, remainder)| {
            let declaration = declaration.trim();
            let root = declaration.split_ascii_whitespace().next().unwrap_or("");
            matches!(root, "html" | "ncx")
                && !declaration.contains(['[', ']', '<'])
                && !remainder.contains("<!DOCTYPE")
        });
    Document::parse_with_options(
        text,
        ParsingOptions {
            allow_dtd: simple_doctype,
            nodes_limit: 300_000,
            ..Default::default()
        },
    )
    .map_err(|_| Error::bad("EPUB 文档结构不受支持或已损坏"))
}
pub(crate) fn find<'a, 'b>(node: Node<'a, 'b>, name: &str) -> Option<Node<'a, 'b>> {
    node.descendants()
        .find(|n| n.is_element() && n.tag_name().name() == name)
}
pub(crate) fn resolve(base: &str, href: &str) -> Result<String> {
    let href = href.split('#').next().unwrap_or("");
    let path = percent_encoding::percent_decode_str(href)
        .decode_utf8()
        .map_err(|_| Error::bad("EPUB 路径编码无效"))?;
    if path.starts_with('/') || path.contains(['\\', ':', '\0']) {
        return Err(Error::bad("EPUB 引用路径无效"));
    }
    let mut parts: Vec<&str> = base.split('/').filter(|p| !p.is_empty()).collect();
    for p in path.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop().ok_or_else(|| Error::bad("EPUB 引用越界"))?;
            }
            _ => parts.push(p),
        }
    }
    Ok(parts.join("/"))
}
pub(crate) fn body_text(node: Node, out: &mut String, mut enter: impl FnMut(Node, usize)) {
    let mut work = vec![(node, false)];
    while let Some((n, closing)) = work.pop() {
        if n.is_text() {
            out.push_str(n.text().unwrap_or(""));
            continue;
        }
        let tag = n.tag_name().name();
        if matches!(
            tag,
            "script" | "style" | "noscript" | "svg" | "audio" | "video"
        ) {
            continue;
        }
        if !closing && n.is_element() {
            enter(n, out.len());
        }
        let block = matches!(tag, "p" | "div" | "li" | "h1" | "h2" | "h3" | "section");
        if block || tag == "br" {
            out.push('\n');
        }
        if !closing {
            if block {
                work.push((n, true));
            }
            work.extend(n.children().rev().map(|child| (child, false)));
        }
    }
}
fn epub(book: &mut Book, bytes: &[u8]) -> Result<()> {
    let mut zip = Archive::new(Cursor::new(bytes)).map_err(|_| Error::bad("EPUB 压缩包无效"))?;
    crate::epub::index(&mut zip, book)?;
    Ok(())
}

pub(crate) fn epub_metadata(metadata: Node) -> serde_json::Map<String, serde_json::Value> {
    use serde_json::{Map, Value, json};
    let mut result = Map::new();
    let mut authors = Vec::new();
    let mut tags = Vec::new();
    let collection_types: HashMap<_, _> = metadata
        .children()
        .filter(|n| n.attribute("property") == Some("collection-type"))
        .filter_map(|n| Some((n.attribute("refines")?.strip_prefix('#')?, n.text()?.trim())))
        .collect();
    let mut collection = None;
    let mut explicit_series = false;
    let mut position = None;
    for n in metadata.children().filter(|n| n.is_element()) {
        let name = n.tag_name().name();
        let value = n
            .descendants()
            .filter(Node::is_text)
            .filter_map(|n| n.text())
            .flat_map(str::chars)
            .take(if name == "description" { 8000 } else { 500 })
            .collect::<String>();
        let value = value.trim();
        let field = match name {
            "creator" => {
                if !value.is_empty()
                    && authors.len() < 32
                    && !authors.iter().any(|author| author == value)
                {
                    authors.push(value.to_owned());
                }
                continue;
            }
            "subject" => {
                let tag: String = value.chars().take(100).collect();
                if !tag.is_empty() && tags.len() < 64 && !tags.contains(&tag) {
                    tags.push(tag);
                }
                continue;
            }
            "publisher" | "language" | "description" => name,
            "date" => "pubdate",
            "identifier" => {
                let candidate = value
                    .trim_start_matches("urn:isbn:")
                    .replace(['-', ' '], "");
                if valid_isbn(&candidate) {
                    result.entry("isbn").or_insert(Value::String(candidate));
                }
                continue;
            }
            "meta" => {
                let content = n.attribute("content").unwrap_or(value).trim();
                match n.attribute("name").or_else(|| n.attribute("property")) {
                    Some("calibre:series") if !content.is_empty() => {
                        result.insert(
                            "series".into(),
                            json!(content.chars().take(500).collect::<String>()),
                        );
                    }
                    Some("calibre:series_index") => {
                        position = content.parse::<f64>().ok().filter(|v| v.is_finite());
                    }
                    Some("belongs-to-collection")
                        if !content.is_empty()
                            && n.attribute("refines").is_none()
                            && !explicit_series =>
                    {
                        let id = n.attribute("id");
                        match id.and_then(|id| collection_types.get(id)) {
                            Some(&"series") => explicit_series = true,
                            None if collection.is_none() => {}
                            _ => continue,
                        }
                        collection = Some((id, content.chars().take(500).collect::<String>()));
                    }
                    _ => {}
                }
                continue;
            }
            _ => continue,
        };
        if !value.is_empty() {
            result.entry(field).or_insert(json!(value));
        }
    }
    if let Some((id, name)) = collection
        && !result.contains_key("series")
    {
        result.insert("series".into(), json!(name));
        if let Some(id) = id {
            position = metadata
                .children()
                .find(|n| {
                    n.attribute("property") == Some("group-position")
                        && n.attribute("refines").and_then(|v| v.strip_prefix('#')) == Some(id)
                })
                .and_then(|n| n.text()?.trim().parse::<f64>().ok())
                .filter(|v| v.is_finite());
        }
    }
    if let Some(p) = position {
        result.insert("seriesIndex".into(), json!(p));
    }
    if !authors.is_empty() {
        result.insert(
            "author".into(),
            json!(authors.join("、").chars().take(500).collect::<String>()),
        );
    }
    if !tags.is_empty() {
        result.insert("tags".into(), json!(tags));
    }
    result
}

fn valid_isbn(value: &str) -> bool {
    let bytes = value.as_bytes();
    if !matches!(bytes.len(), 10 | 13) {
        return false;
    }
    let mut sum = 0u32;
    for (i, &ch) in bytes.iter().enumerate() {
        let digit = match ch {
            b'0'..=b'9' => u32::from(ch - b'0'),
            b'x' | b'X' if bytes.len() == 10 && i == 9 => 10,
            _ => return false,
        };
        let weight = if bytes.len() == 10 {
            10 - i as u32
        } else if i % 2 == 0 {
            1
        } else {
            3
        };
        sum += digit * weight;
    }
    if bytes.len() == 10 {
        sum.is_multiple_of(11)
    } else {
        (value.starts_with("978") || value.starts_with("979")) && sum.is_multiple_of(10)
    }
}
