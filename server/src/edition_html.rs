use crate::{
    db::{Error, Result},
    format,
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use roxmltree::Node;
use std::{collections::HashMap, fmt::Write};

// Rebuild a passive document. Only attributes emitted here enter the reader frame.
fn escaped(out: &mut String, text: &str) {
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(c),
        }
    }
}
fn attr(out: &mut String, name: &str, value: &str) {
    out.push(' ');
    out.push_str(name);
    out.push_str("=\"");
    escaped(out, value);
    out.push('"');
}
pub(super) struct OfflineLinks<'a> {
    pub book: &'a str,
    pub legacy: bool,
    pub paths: &'a [String],
}
impl OfflineLinks<'_> {
    fn marker(&self, path: &str) -> Option<String> {
        let i = self.paths.binary_search_by(|s| s.as_str().cmp(path)).ok()?;
        Some(format!("urn:reader-rs:{}:{i}:", self.book))
    }
    pub(super) fn url(&self, document: &str, href: &str) -> String {
        if href.starts_with('#') {
            return href.into();
        }
        let base = document.rsplit_once('/').map_or("", |s| s.0);
        let resolved = format::resolve(base, href)
            .ok()
            .and_then(|path| self.marker(&path));
        resolved
            .map(|mut url| {
                if let Some((_, fragment)) = href.split_once('#') {
                    url.push('#');
                    url.push_str(fragment);
                }
                url
            })
            .unwrap_or_else(|| "about:blank".into())
    }
}
fn common(
    out: &mut String,
    node: Node,
    path: &str,
    links: Option<&OfflineLinks<'_>>,
) -> Result<()> {
    if node.attribute("id").is_none()
        && let Some(id) = node
            .attribute(("http://www.w3.org/XML/1998/namespace", "id"))
            .or_else(|| {
                node.has_tag_name("a")
                    .then(|| node.attribute("name"))
                    .flatten()
            })
    {
        attr(out, "id", id);
    }
    for name in [
        "class",
        "id",
        "lang",
        "dir",
        "style",
        "title",
        "role",
        "aria-label",
        "colspan",
        "rowspan",
        "start",
        "value",
    ] {
        if let Some(value) = node.attribute(name) {
            if name == "style"
                && let Some(links) = links
            {
                attr(out, name, &crate::edition_css::rewrite(value, path, links)?);
            } else {
                attr(out, name, value);
            }
        }
    }
    if let Some(lang) = node.attribute(("http://www.w3.org/XML/1998/namespace", "lang"))
        && node.attribute("lang").is_none()
    {
        attr(out, "lang", lang);
    }
    if let Some(kind) = node.attribute(("http://www.idpf.org/2007/ops", "type")) {
        attr(out, "epub:type", kind);
    }
    Ok(())
}
struct Writer<'a> {
    out: String,
    path: &'a str,
    assets: &'a HashMap<String, &'static str>,
    compact: usize,
    links: Option<&'a OfflineLinks<'a>>,
}
pub(crate) fn target(
    document: &str,
    href: &str,
    assets: &HashMap<String, &'static str>,
) -> Option<(String, Option<String>)> {
    let (file, fragment) = href
        .split_once('#')
        .map_or((href, None), |(p, f)| (p, Some(f)));
    let base = document.rsplit_once('/').map_or("", |s| s.0);
    let path = if file.is_empty() {
        document.to_owned()
    } else {
        format::resolve(base, file).ok()?
    };
    assets.contains_key(&path).then_some(())?;
    let fragment = fragment.and_then(|s| {
        percent_encoding::percent_decode_str(s)
            .decode_utf8()
            .ok()
            .map(|s| s.into_owned())
    });
    Some((path, fragment))
}
// An SVG may be opened directly as a document or cached as a blob. Accept local
// paint references and presentation values without copying arbitrary CSS/URLs.
fn svg_paint(name: &str, value: &str) -> bool {
    if !matches!(
        name,
        "fill"
            | "stroke"
            | "color"
            | "stroke-width"
            | "stroke-linecap"
            | "stroke-linejoin"
            | "stroke-dasharray"
            | "stroke-dashoffset"
            | "fill-rule"
            | "clip-rule"
            | "clip-path"
            | "mask"
            | "opacity"
            | "fill-opacity"
            | "stroke-opacity"
            | "stop-color"
            | "stop-opacity"
            | "font-family"
            | "font-size"
            | "font-weight"
            | "font-style"
            | "text-anchor"
            | "dominant-baseline"
            | "visibility"
            | "display"
    ) {
        return false;
    }
    let value = value.trim();
    if let Some(id) = value
        .strip_prefix("url(#")
        .and_then(|v| v.strip_suffix(')'))
    {
        return !id.is_empty()
            && id
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'));
    }
    if let Some(inside) = ["rgb(", "rgba(", "hsl(", "hsla("]
        .iter()
        .find_map(|p| value.strip_prefix(p))
        .and_then(|v| v.strip_suffix(')'))
    {
        return inside
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, '.' | '%' | ',' | ' ' | '-' | '/'));
    }
    value
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, '#' | '.' | '%' | ' ' | ',' | '-' | '_'))
}

impl Writer<'_> {
    fn target(&self, href: &str) -> Option<(String, Option<String>)> {
        target(self.path, href, self.assets)
    }
    fn resource(&self, href: &str, kind: &str) -> Option<String> {
        let (path, _) = self.target(href)?;
        if !self.assets.get(&path)?.starts_with(kind) {
            return None;
        }
        if let Some(links) = self.links {
            return links.marker(&path);
        }
        let encoded = path
            .split('/')
            .map(|s| utf8_percent_encode(s, NON_ALPHANUMERIC).to_string())
            .collect::<Vec<_>>()
            .join("/");
        Some("../".repeat(self.path.bytes().filter(|&b| b == b'/').count()) + &encoded)
    }
    fn image(&mut self, node: Node, href: &str) -> Result<()> {
        if let Some(url) = self.resource(href, "image/") {
            self.out.push_str("<img");
            common(&mut self.out, node, self.path, self.links)?;
            attr(&mut self.out, "src", &url);
            for key in ["alt", "width", "height"] {
                if let Some(value) = node.attribute(key) {
                    attr(&mut self.out, key, value)
                }
            }
            self.out.push('>');
        }
        Ok(())
    }
    fn css(&mut self, node: Node) -> Result<()> {
        if node.has_tag_name("style") {
            self.out.push_str("<style>");
            for child in node.children().filter(|c| c.is_text()) {
                let css = child.text().unwrap_or("");
                let rewritten = self
                    .links
                    .map(|links| crate::edition_css::rewrite(css, self.path, links))
                    .transpose()?;
                self.out
                    .push_str(&rewritten.as_deref().unwrap_or(css).replace('<', "\\3c "));
            }
            self.out.push_str("</style>");
        } else if node.has_tag_name("link")
            && node
                .attribute("rel")
                .unwrap_or("")
                .split_ascii_whitespace()
                .any(|s| s.eq_ignore_ascii_case("stylesheet"))
            && let Some(url) = node
                .attribute("href")
                .and_then(|s| self.resource(s, "text/css"))
        {
            self.out.push_str("<link rel=\"stylesheet\"");
            attr(&mut self.out, "href", &url);
            if let Some(media) = node.attribute("media") {
                attr(&mut self.out, "media", media)
            }
            self.out.push('>');
        }
        Ok(())
    }
    fn svg(&mut self, node: Node, depth: usize) -> Result<()> {
        if depth > 128 || self.out.len() > 32 * 1024 * 1024 {
            return Err(Error::bad("矢量图页结构超过限制"));
        }
        if node.is_text() {
            if node
                .parent_element()
                .is_some_and(|p| matches!(p.tag_name().name(), "text" | "tspan" | "title" | "desc"))
            {
                escaped(&mut self.out, node.text().unwrap_or(""));
            }
            return Ok(());
        }
        if !node.is_element() {
            return Ok(());
        }
        let tag = node.tag_name().name();
        if !matches!(
            tag,
            "svg"
                | "g"
                | "defs"
                | "symbol"
                | "use"
                | "image"
                | "title"
                | "desc"
                | "path"
                | "rect"
                | "circle"
                | "ellipse"
                | "line"
                | "polyline"
                | "polygon"
                | "text"
                | "tspan"
                | "clipPath"
                | "mask"
                | "linearGradient"
                | "radialGradient"
                | "stop"
                | "pattern"
        ) {
            return Ok(());
        }
        self.out.push('<');
        self.out.push_str(tag);
        if tag == "svg" {
            attr(&mut self.out, "xmlns", "http://www.w3.org/2000/svg");
        }
        for a in node.attributes().filter(|a| a.namespace().is_none()) {
            let key = a.name();
            let value = a.value();
            if matches!(
                key,
                "id" | "class"
                    | "role"
                    | "aria-label"
                    | "viewBox"
                    | "preserveAspectRatio"
                    | "d"
                    | "points"
                    | "x"
                    | "y"
                    | "x1"
                    | "x2"
                    | "y1"
                    | "y2"
                    | "cx"
                    | "cy"
                    | "r"
                    | "rx"
                    | "ry"
                    | "dx"
                    | "dy"
                    | "width"
                    | "height"
                    | "transform"
                    | "gradientUnits"
                    | "gradientTransform"
                    | "patternUnits"
                    | "patternTransform"
                    | "offset"
                    | "textLength"
                    | "lengthAdjust"
            ) || svg_paint(key, value)
            {
                attr(&mut self.out, key, value);
            } else if key == "style" {
                let safe: Vec<_> = value
                    .split(';')
                    .filter_map(|decl| decl.split_once(':'))
                    .filter(|(k, v)| svg_paint(k.trim(), v.trim()))
                    .map(|(k, v)| format!("{}:{}", k.trim(), v.trim()))
                    .collect();
                if !safe.is_empty() {
                    attr(&mut self.out, key, &safe.join(";"));
                }
            }
        }
        let href = node
            .attribute("href")
            .or_else(|| node.attribute(("http://www.w3.org/1999/xlink", "href")));
        if tag == "image" {
            if let Some(url) = href.and_then(|s| self.resource(s, "image/")) {
                attr(&mut self.out, "href", &url);
            }
        } else if tag == "use"
            && let Some(href) = href.filter(|s| s.starts_with('#'))
        {
            attr(&mut self.out, "href", href);
        }
        self.out.push('>');
        for child in node.children() {
            self.svg(child, depth + 1)?;
        }
        self.out.push_str("</");
        self.out.push_str(tag);
        self.out.push('>');
        Ok(())
    }

    fn node(&mut self, node: Node, depth: usize) -> Result<()> {
        if depth > 128 || self.out.len() > 32 * 1024 * 1024 {
            return Err(Error::bad("出版章节结构超过限制"));
        }
        if node.is_text() {
            let text = node.text().unwrap_or("");
            let count = text.chars().filter(|c| !c.is_whitespace()).count();
            if count > 0 {
                write!(&mut self.out, "<!--rs:{}-->", self.compact).expect("string");
                self.compact += count;
            }
            escaped(&mut self.out, text);
            return Ok(());
        }
        if !node.is_element() {
            return Ok(());
        }
        let tag = node.tag_name().name();
        match tag {
            "script" | "noscript" | "audio" | "video" => return Ok(()),
            "link" | "style" => {
                self.css(node)?;
                return Ok(());
            }
            "svg" if !self.links.is_some_and(|l| l.legacy) => return self.svg(node, depth),
            "svg" => {
                for image in node
                    .descendants()
                    .filter(|n| n.is_element() && n.tag_name().name() == "image")
                {
                    if let Some(href) = image
                        .attribute("href")
                        .or_else(|| image.attribute(("http://www.w3.org/1999/xlink", "href")))
                    {
                        self.image(image, href)?
                    }
                }
                return Ok(());
            }
            "img" => {
                if let Some(src) = node.attribute("src") {
                    self.image(node, src)?
                }
                return Ok(());
            }
            "br" | "hr" | "wbr" => {
                write!(&mut self.out, "<{tag}>").expect("string");
                return Ok(());
            }
            _ => {}
        }
        let allowed = matches!(
            tag,
            "body"
                | "a"
                | "p"
                | "div"
                | "span"
                | "section"
                | "article"
                | "aside"
                | "header"
                | "footer"
                | "main"
                | "nav"
                | "h1"
                | "h2"
                | "h3"
                | "h4"
                | "h5"
                | "h6"
                | "figure"
                | "figcaption"
                | "ruby"
                | "rt"
                | "rp"
                | "rb"
                | "rtc"
                | "em"
                | "i"
                | "strong"
                | "b"
                | "u"
                | "s"
                | "small"
                | "sub"
                | "sup"
                | "mark"
                | "blockquote"
                | "cite"
                | "q"
                | "abbr"
                | "code"
                | "pre"
                | "kbd"
                | "samp"
                | "ul"
                | "ol"
                | "li"
                | "dl"
                | "dt"
                | "dd"
                | "table"
                | "thead"
                | "tbody"
                | "tfoot"
                | "tr"
                | "td"
                | "th"
                | "caption"
                | "bdi"
                | "bdo"
        );
        if allowed {
            write!(&mut self.out, "<{tag}").expect("string");
            common(&mut self.out, node, self.path, self.links)?;
            if tag == "a"
                && let Some((path, fragment)) = node.attribute("href").and_then(|v| self.target(v))
                && self
                    .assets
                    .get(&path)
                    .is_some_and(|m| m.starts_with("text/html"))
            {
                attr(&mut self.out, "href", "#");
                attr(&mut self.out, "data-reader-document", &path);
                if let Some(id) = fragment {
                    attr(&mut self.out, "data-reader-fragment", &id)
                }
            }
            self.out.push('>');
        }
        for child in node.children() {
            self.node(child, depth + 1)?
        }
        if allowed {
            write!(&mut self.out, "</{tag}>").expect("string");
        }
        Ok(())
    }
}

pub(super) fn svg_document(
    raw: &str,
    path: &str,
    assets: &HashMap<String, &'static str>,
    links: Option<&OfflineLinks<'_>>,
) -> Result<String> {
    let doc = format::xml(raw)?;
    let root = doc.root_element();
    if root.tag_name().name() != "svg" {
        return Err(Error::bad("EPUB 矢量资源无效"));
    }
    let mut writer = Writer {
        out: String::new(),
        path,
        assets,
        compact: 0,
        links,
    };
    writer.svg(root, 0)?;
    Ok(writer.out)
}

pub(super) fn document(
    raw: &str,
    fixed: bool,
    path: &str,
    assets: &HashMap<String, &'static str>,
    links: Option<&OfflineLinks<'_>>,
) -> Result<String> {
    let doc = format::xml(raw)?;
    let body = format::find(doc.root(), "body").ok_or_else(|| Error::bad("出版章节缺少正文"))?;
    let mut writer = Writer {
        out: "<!doctype html><html".into(),
        path,
        assets,
        compact: 0,
        links,
    };
    common(&mut writer.out, doc.root_element(), path, links)?;
    writer.out.push_str("><head>");
    if links.is_some() {
        writer.out.push_str("<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'none'; style-src 'unsafe-inline' blob:; img-src blob:; font-src blob:; form-action 'none'; base-uri 'none'\">");
    }
    writer.out.push_str("<meta charset=\"utf-8\"><meta name=\"reader-edition\" content=\"1\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><style>");
    writer.out.push_str(if fixed {"html,body{margin:0;padding:0;width:100%;height:100%}"}else{"img{max-inline-size:100%;block-size:auto}body{overflow-wrap:break-word;margin:1em;line-height:1.65}"});
    writer.out.push_str("::highlight(reader-note-blue){background:#c8e0f4;color:#25261e}::highlight(reader-note-amber){background:#f7e1a2;color:#25261e}::highlight(reader-note-green){background:#cce4c4;color:#25261e}::highlight(reader-note-pink){background:#f5cfd7;color:#25261e}</style>");
    if let Some(head) = format::find(doc.root(), "head") {
        for child in head.children().filter(|n| n.is_element()) {
            writer.css(child)?
        }
    }
    writer.out.push_str("</head>");
    writer.node(body, 0)?;
    writer.out.push_str("</html>");
    Ok(writer.out)
}
