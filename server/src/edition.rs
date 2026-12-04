use crate::{
    auth::{digest, session, token, user},
    db::{Error, Result, Store},
    edition_html,
    epub::{self, Section},
    format::{self, Archive, Book},
    library::{available, read_book},
};
use axum::{
    Json,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    io::{Cursor, Read},
    path::Path as FsPath,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;

const BUDGET: usize = 64 * 1024 * 1024;
const RESOURCE_LIMIT: usize = 16 * 1024 * 1024;
const TTL: Duration = Duration::from_secs(2 * 60 * 60);

fn gone() -> Error {
    Error(
        StatusCode::NOT_FOUND,
        "出版资源不可用，请重新打开出版排版".into(),
    )
}

#[derive(Serialize)]
struct TocEntry {
    title: String,
    depth: usize,
    path: String,
    fragment: Option<String>,
}

fn publication_toc(
    raw: &str,
    document: &str,
    ncx: bool,
    spine: &[Section],
    assets: &HashMap<String, &'static str>,
) -> Option<Vec<TocEntry>> {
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
    for node in root
        .descendants()
        .filter(|n| n.has_tag_name(if ncx { "navPoint" } else { "a" }))
    {
        let (label, href, container) = if ncx {
            let Some(label) = node.children().find(|n| n.has_tag_name("navLabel")) else {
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
            continue;
        };
        if !assets
            .get(&path)
            .is_some_and(|m| m.starts_with("text/html"))
            && !spine.iter().any(|s| s.path == path)
        {
            continue;
        }
        let title: String = label
            .descendants()
            .filter(|n| n.is_text())
            .filter_map(|n| n.text())
            .collect();
        let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
        if !title.is_empty() {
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
            });
        }
        if entries.len() >= 8192 {
            break;
        }
    }
    Some(entries)
}

#[derive(Deserialize, Default)]
pub struct EditionQuery {
    mode: Option<String>,
    fonts: Option<u8>,
}
impl EditionQuery {
    fn version(&self) -> Option<u8> {
        match self.mode.as_deref() {
            Some("offline-v1") => Some(1),
            Some("offline-v2") => Some(2),
            Some("offline-v3") => Some(3),
            _ => None,
        }
    }
}

struct Publication {
    fonts: std::collections::BTreeMap<String, crate::epub_fonts::FontKey>,
    paths: Vec<String>,
    legacy_paths: Vec<String>,
    id: String,
    bytes: Vec<u8>,
    assets: HashMap<String, &'static str>,
    spine: Vec<Section>,
    spreads: Vec<epub::SpreadRule>,
    image_only: bool,
    rtl: bool,
    toc: Vec<TocEntry>,
}

impl Publication {
    fn parse(id: &str, bytes: Vec<u8>, indexed_pages: usize) -> Result<Self> {
        let mut zip = Archive::new(Cursor::new(bytes.as_slice()))
            .map_err(|_| Error::bad("EPUB 压缩包无效"))?;
        let mut book = Book::default();
        let epub::Package {
            fonts,
            assets,
            sections: spine,
            spreads,
            nav,
            ncx,
            rtl,
            image_only,
        } = epub::index(&mut zip, &mut book)?;
        if book.pages.len() != indexed_pages {
            return Err(Error::conflict("出版物与已有分页不一致，请核对原书和索引"));
        }
        let mut budget = BUDGET;
        let mut toc = Vec::new();
        for (path, old_format) in [(nav, false), (ncx, true)] {
            if let Some(path) = path
                && let Ok(xml) = format::entry(&mut zip, &path, &mut budget)
                && let Some(entries) = publication_toc(&xml, &path, old_format, &spine, &assets)
                && !entries.is_empty()
            {
                toc = entries;
                break;
            }
        }
        let mut paths: Vec<_> = assets.keys().cloned().collect();
        paths.sort_unstable();
        let legacy_paths = paths
            .iter()
            .filter(|p| assets[*p] != "image/svg+xml")
            .cloned()
            .collect();
        Ok(Self {
            fonts,
            paths,
            legacy_paths,
            spreads,
            toc,
            id: id.to_owned(),
            bytes,
            assets,
            spine,
            image_only,
            rtl,
        })
    }

    fn resource(
        &self,
        path: &str,
        version: Option<u8>,
        restore_fonts: bool,
    ) -> Result<(&'static str, Vec<u8>)> {
        let mime = *self.assets.get(path).ok_or_else(gone)?;
        let mut zip = Archive::new(Cursor::new(self.bytes.as_slice())).map_err(|_| gone())?;
        let links = version.map(|v| edition_html::OfflineLinks {
            legacy: v == 1,
            book: &self.id,
            paths: if v == 1 {
                &self.legacy_paths
            } else {
                &self.paths
            },
        });
        if mime == "image/svg+xml" {
            if version == Some(1) {
                return Err(gone());
            }
            let mut budget = BUDGET;
            let raw = format::entry(&mut zip, path, &mut budget)?;
            return Ok((
                mime,
                edition_html::svg_document(&raw, path, &self.assets, links.as_ref())?.into_bytes(),
            ));
        }
        if mime.starts_with("text/html") {
            let mut budget = BUDGET;
            let raw = format::entry(&mut zip, path, &mut budget)?;
            let fixed = version != Some(1)
                && (self.image_only || self.spine.iter().any(|s| s.path == path && s.fixed));
            let html = edition_html::document(&raw, fixed, path, &self.assets, links.as_ref())?;
            return Ok((mime, html.into_bytes()));
        }
        let file = zip.by_name(path).map_err(|_| gone())?;
        if file.size() > RESOURCE_LIMIT as u64 {
            return Err(Error::bad("出版资源超过 16 MiB"));
        }
        let mut bytes = Vec::new();
        file.take(RESOURCE_LIMIT as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > RESOURCE_LIMIT {
            return Err(Error::bad("出版资源超过 16 MiB"));
        }
        if mime.starts_with("text/css")
            && let Some(links) = links
        {
            let (css, _, _) = encoding_rs::UTF_8.decode(&bytes);
            let css = crate::edition_css::rewrite(&css, path, &links)?;
            return Ok((mime, css.into_bytes()));
        }
        if restore_fonts && let Some(key) = self.fonts.get(path) {
            key.restore(&mut bytes);
        }
        Ok((mime, bytes))
    }
}

#[derive(Clone)]
struct Grant {
    owner: String,
    book: String,
    expires: Instant,
}

pub struct Editions {
    packages: Mutex<VecDeque<Arc<Publication>>>,
    grants: Mutex<HashMap<String, Grant>>,
    workers: Arc<Semaphore>,
}
impl Default for Editions {
    fn default() -> Self {
        Self {
            packages: Default::default(),
            grants: Default::default(),
            workers: Arc::new(Semaphore::new(4)),
        }
    }
}

impl Editions {
    fn publication(&self, db: &Connection, root: &FsPath, id: &str) -> Result<Arc<Publication>> {
        let mut cache = self.packages.lock().map_err(Error::internal)?;
        if let Some(index) = cache.iter().position(|p| p.id == id) {
            let book = cache.remove(index).expect("position exists");
            cache.push_back(book.clone());
            return Ok(book);
        }
        let (count,kindle) = db
            .query_row(
                "SELECT pages,format='kindle' FROM books WHERE id=? AND format IN ('epub','kindle')",
                [id],
                |r| Ok((r.get::<_,u32>(0)?,r.get::<_,bool>(1)?)),
            )
            .optional()?
            .ok_or_else(gone)?;
        let mut query = db.prepare("SELECT path FROM locations WHERE book=? ORDER BY path")?;
        for location in query.query_map([id], |r| r.get::<_, String>(0))? {
            let path = root.join(location?);
            if let Ok(bytes) = read_book(root, &path)
                && digest(&bytes) == id
            {
                let bytes = if kindle {
                    crate::kindle::publication(db, id, &bytes)?
                } else {
                    bytes
                };
                let book = Arc::new(Publication::parse(id, bytes, count as usize)?);
                if cache.len() == 3 {
                    cache.pop_front();
                }
                cache.push_back(book.clone());
                return Ok(book);
            }
        }
        Err(Error::conflict("原书已移动或变化，请重新扫描书库"))
    }
    fn grant(&self, owner: String, book: String) -> Result<String> {
        let mut grants = self.grants.lock().map_err(Error::internal)?;
        let now = Instant::now();
        grants.retain(|_, g| g.expires > now);
        if let Some((ticket, g)) = grants
            .iter_mut()
            .find(|(_, g)| g.owner == owner && g.book == book)
        {
            g.expires = now + TTL;
            return Ok(ticket.clone());
        }
        if grants.len() >= 4096 {
            return Err(Error(
                StatusCode::TOO_MANY_REQUESTS,
                "已打开的出版物过多".into(),
            ));
        }
        let ticket = token();
        grants.insert(
            ticket.clone(),
            Grant {
                owner,
                book,
                expires: now + TTL,
            },
        );
        Ok(ticket)
    }
    fn lookup(&self, ticket: &str) -> Result<Grant> {
        let mut grants = self.grants.lock().map_err(Error::internal)?;
        let grant = grants
            .get_mut(ticket)
            .filter(|g| g.expires > Instant::now())
            .ok_or_else(gone)?;
        grant.expires = Instant::now() + TTL;
        Ok(grant.clone())
    }
}

pub async fn open(
    State(store): State<Store>,
    Path(id): Path<String>,
    Query(options): Query<EditionQuery>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let editions = store.editions.clone();
    let root = store.books.clone();
    let permit = editions
        .workers
        .clone()
        .acquire_owned()
        .await
        .map_err(Error::internal)?;
    store
        .work(move |db| {
            let _permit = permit;
            available(db,user(db,&key)?.id,&id)?;
            crate::library::upgrade_epub(db,&root,&id)?;
            let book = editions.publication(db, &root, &id)?;
            let ticket = editions.grant(key, id)?;
            let mut layout=json!({"root":format!("/api/v1/edition/{ticket}/"),"sections":book.spine,"toc":book.toc});
            if options.version()==Some(1) {
                if book.spine.iter().any(|s|s.visual) {return Err(Error::bad("请更新离线书房或 Android 应用后下载图册"));}
                layout["sections"]=json!(book.spine.iter().map(|s|json!({"path":s.path,"title":s.title,"firstPage":s.first_page,"starts":s.starts})).collect::<Vec<_>>());
            } else {
                layout["imageOnly"]=json!(book.image_only);
                layout["rtl"]=json!(book.rtl);
            }
            if options.version().is_none_or(|v|v>=3) { layout["spreads"]=json!(book.spreads); }
            if let Some(v)=options.version() {
                layout["version"] = json!(v);
                if options.fonts == Some(1) { layout["embeddedFonts"] = json!(book.fonts.keys().collect::<Vec<_>>()); }
                let paths=if v==1 {&book.legacy_paths} else {&book.paths};
                layout["files"] = json!(paths.iter().map(|p| json!({"path":p,"type":book.assets[p]})).collect::<Vec<_>>());
            }
            Ok(Json(layout))
        })
        .await
}

pub async fn resource(
    State(store): State<Store>,
    Path((ticket, path)): Path<(String, String)>,
    Query(options): Query<EditionQuery>,
    headers: HeaderMap,
) -> Result<Response> {
    let editions = store.editions.clone();
    let grant = editions.lookup(&ticket)?;
    let root = store.books.clone();
    let permit = editions
        .workers
        .clone()
        .acquire_owned()
        .await
        .map_err(Error::internal)?;
    let version = options.version();
    let (mime, bytes) = store
        .work(move |db| {
            let _permit = permit;
            available(db, user(db, &grant.owner)?.id, &grant.book)?;
            editions.publication(db, &root, &grant.book)?.resource(
                &path,
                version,
                version.is_none() || options.fonts == Some(1),
            )
        })
        .await?;
    // Restrict CSS loads (including @import and font URLs) to this grant's own path.
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<axum::http::uri::Authority>().ok())
        .filter(|a| {
            a.as_str()
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b))
        })
        .ok_or_else(|| Error::bad("请求主机无效"))?;
    let scope =
        format!("http://{host}/api/v1/edition/{ticket}/ https://{host}/api/v1/edition/{ticket}/");
    let policy = format!(
        "sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline' {scope}; img-src {scope}; font-src {scope}; script-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'"
    );
    let mut response = Response::builder();
    if version.is_some() {
        response = response.header("x-reader-sha256", digest(&bytes));
    }
    response
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_SECURITY_POLICY, policy)
        .body(Body::from(bytes))
        .map_err(Error::internal)
}
