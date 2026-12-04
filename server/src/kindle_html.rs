use crate::db::{Error, Result};
use dom_query::{Document, Node, NodeData};
use std::collections::HashSet;

const LIMIT: usize = 12 * 1024 * 1024;
const XHTML: &str = "http://www.w3.org/1999/xhtml";
const SVG: &str = "http://www.w3.org/2000/svg";

// MOBI6 is HTML. Normalize the recovered HTML5 tree before the common EPUB indexer and sanitizer use it.
pub fn xhtml(bytes: &[u8]) -> Result<String> {
    if bytes.len() > 8 * 1024 * 1024
        || bytes.iter().filter(|&&b| b == b'<').take(150_001).count() > 150_000
    {
        return Err(Error::bad("Kindle 章节排版超过限制"));
    }
    let raw = std::str::from_utf8(bytes).map_err(|_| Error::bad("Kindle 章节编码无效"))?;
    let doc = Document::from(raw);
    let mut out = String::new();
    for child in doc.root().children_it(false) {
        write(child, "", &mut out, 0)?;
    }
    Ok(out)
}

fn name_ok(s: &str) -> bool {
    let mut bytes = s.bytes();
    bytes
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == b'_')
        && bytes.all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
}
fn escape(out: &mut String, value: &str) {
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t'
            | '\r'
            | '\n'
            | '\u{20}'..='\u{d7ff}'
            | '\u{e000}'..='\u{fffd}'
            | '\u{10000}'..='\u{10ffff}' => out.push(c),
            _ => out.push('\u{fffd}'),
        }
    }
}
fn attr(out: &mut String, k: &str, v: &str) {
    out.push(' ');
    out.push_str(k);
    out.push_str("=\"");
    escape(out, v);
    out.push('"');
}
fn write(node: Node, parent_ns: &str, out: &mut String, depth: usize) -> Result<()> {
    if depth > 128 || out.len() > LIMIT {
        return Err(Error::bad("Kindle 章节排版超过限制"));
    }
    let element = node
        .query(|n| match &n.data {
            NodeData::Text { contents } => {
                escape(out, contents.as_ref());
                None
            }
            NodeData::Element(el) => {
                let raw = el.name.local.as_ref();
                let ns = el.name.ns.as_ref();
                let name = if name_ok(raw) { raw } else { "span" };
                // The HTML5 parser may put everything following this Mobipocket marker inside it.
                if raw == "mbp:pagebreak" {
                    out.push_str("<hr/>");
                }
                out.push('<');
                out.push_str(name);
                if ns != parent_ns {
                    attr(out, "xmlns", ns);
                }
                if name == "html" && ns == XHTML {
                    attr(out, "xmlns:epub", "http://www.idpf.org/2007/ops");
                    attr(out, "xmlns:xlink", "http://www.w3.org/1999/xlink");
                }
                let mut seen = HashSet::new();
                for a in &el.attrs {
                    let k = a.name.local.as_ref();
                    if k == "xmlns"
                        || a.name
                            .prefix
                            .as_ref()
                            .is_some_and(|x| x.as_ref() == "xmlns")
                    {
                        continue;
                    }
                    let key = match (a.name.prefix.as_ref().map(|p| p.as_ref()), k) {
                        (Some("xlink"), "href") if ns == SVG => "xlink:href",
                        (Some("xml"), "lang") => "xml:lang",
                        (None, "epub:type" | "xml:lang" | "xlink:href") => k,
                        (None, _) if name_ok(k) => k,
                        _ => continue,
                    };
                    if seen.insert(key) {
                        attr(out, key, a.value.as_ref());
                    }
                }
                if name == "a"
                    && !seen.contains("id")
                    && let Some(a) = el.attrs.iter().find(|a| a.name.local.as_ref() == "name")
                {
                    attr(out, "id", a.value.as_ref());
                }
                out.push('>');
                Some((name.to_owned(), ns.to_owned()))
            }
            _ => None,
        })
        .flatten();
    if let Some((name, ns)) = element {
        for child in node.children_it(false) {
            write(child, &ns, out, depth + 1)?;
        }
        out.push_str("</");
        out.push_str(&name);
        out.push('>');
    }
    if out.len() > LIMIT {
        return Err(Error::bad("Kindle 章节展开超过限制"));
    }
    Ok(())
}
