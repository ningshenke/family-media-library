use super::Client;
use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    metadata::CATALOG,
};
use axum::{
    Json,
    body::Body,
    extract::{OriginalUri, Query, State},
    http::{HeaderMap, header},
    response::Response,
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fmt::Write;

const FEED: &str = "application/atom+xml;profile=opds-catalog;kind=acquisition";
const SEARCH: &str = "application/opensearchdescription+xml";
const SIZE: i64 = 50;
#[derive(Deserialize, Default)]
pub struct Filter {
    #[serde(default)]
    search: String,
    page: Option<u32>,
}
#[derive(Serialize)]
struct Book {
    id: String,
    title: String,
    author: String,
    description: String,
    format: String,
    updated: String,
    visible: bool,
    cover: bool,
}
struct Page {
    books: Vec<Book>,
    number: u32,
    next: bool,
}
fn list(db: &Connection, uid: i64, filter: &Filter, include_hidden: bool) -> Result<Page> {
    let number = filter.page.unwrap_or(1);
    if number == 0 || filter.search.chars().count() > 200 {
        return Err(Error::bad("目录页码或搜索词不正确"));
    }
    let sql=format!("{CATALOG} SELECT c.id,c.title,coalesce(json_extract(c.fields,'$.author'),''),coalesce(json_extract(c.fields,'$.description'),''),c.format,
        strftime('%Y-%m-%dT%H:%M:%fZ',max(coalesce(s.added_at,0),coalesce(m.stamp,0))/1000.0,'unixepoch'),s.visible,
        (coalesce(cover.image,src.image) IS NOT NULL OR (src.book IS NULL AND c.format IN ('epub','cbz','kindle')))
        FROM opds_shelf s JOIN catalog c ON c.id=s.book LEFT JOIN opds_modified m ON m.book=c.id
        LEFT JOIN book_cover_choices cover ON cover.book=c.id AND cover.scope=0 LEFT JOIN book_source_covers src ON src.book=c.id
        WHERE s.user_id=?1 AND (?2 OR s.visible) AND (instr(lower(c.title),lower(?3)) OR instr(lower(coalesce(json_extract(c.fields,'$.author'),'')),lower(?3)))
        ORDER BY c.title COLLATE NOCASE,c.id LIMIT ?4 OFFSET ?5");
    let mut query = db.prepare(&sql)?;
    let rows = query.query_map(
        params![
            uid,
            include_hidden,
            filter.search.trim(),
            SIZE + 1,
            i64::from(number - 1) * SIZE
        ],
        |r| {
            Ok(Book {
                id: r.get(0)?,
                title: r.get(1)?,
                author: r.get(2)?,
                description: r.get(3)?,
                format: r.get(4)?,
                updated: r.get(5)?,
                visible: r.get(6)?,
                cover: r.get(7)?,
            })
        },
    )?;
    let mut books = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    let next = books.len() > SIZE as usize;
    books.truncate(SIZE as usize);
    Ok(Page {
        books,
        number,
        next,
    })
}
pub async fn selection(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            let page = list(db, uid, &filter, true)?;
            Ok(Json(
                json!({"books":page.books,"page":page.number,"next":page.next}),
            ))
        })
        .await
}
fn xml(s: &str) -> String {
    s.chars()
        .filter(|&ch| {
            matches!(ch, '\t' | '\n' | '\r') || (ch >= ' ' && ch != '\u{fffe}' && ch != '\u{ffff}')
        })
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
pub(super) fn mime(format: &str) -> &'static str {
    match format {
        "epub" => "application/epub+zip",
        "txt" => "text/plain",
        "pdf" => "application/pdf",
        "cbz" => "application/vnd.comicbook+zip",
        "kindle" => "application/x-mobipocket-ebook",
        _ => "application/octet-stream",
    }
}
fn response(content: &str, body: String) -> Result<Response> {
    Response::builder()
        .header(header::CONTENT_TYPE, content)
        .body(Body::from(body))
        .map_err(Error::internal)
}
fn link(rel: &str, ty: &str, href: &str) -> String {
    format!(
        r#"<link rel="{}" type="{}" href="{}"/>"#,
        rel,
        ty,
        xml(href)
    )
}
pub async fn catalog(
    State(store): State<Store>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Response> {
    let client = Client::from(&headers)?;
    // A relative catalog root also preserves a reverse proxy's external path prefix.
    let base = store.opds_public_url.clone().unwrap_or_else(|| {
        if uri.path().ends_with('/') {
            "../opds"
        } else {
            "opds"
        }
        .to_owned()
    });
    store.work(move|db|{
        let tx=db.transaction()?;
        let uid=client.owner(&tx)?;
        let page=list(&tx,uid,&filter,false)?;
        let (instance,now):(String,String)=tx.query_row("SELECT value,strftime('%Y-%m-%dT%H:%M:%SZ','now') FROM instance_identity WHERE singleton=1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
        let path=|n| format!("{}?search={}&page={}",base,utf8_percent_encode(filter.search.trim(),NON_ALPHANUMERIC),n);
        let mut out=format!(r#"<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><id>urn:reader-rs:{instance}:shelf:{uid}</id><title>Reader RS · 我的书架</title><updated>{now}</updated><author><name>Reader RS</name></author>"#);
        out+=&link("start",FEED,&base);
        out+=&link("self",FEED,&path(page.number));
        out+=&link("search",SEARCH,&format!("{base}/search.xml"));
        if page.number>1 {out+=&link("previous",FEED,&path(page.number-1));}
        if page.next {out+=&link("next",FEED,&path(page.number+1));}
        for book in page.books{
            write!(out,"<entry><id>urn:sha256:{}</id><title>{}</title><updated>{}</updated>",book.id,xml(&book.title),book.updated).unwrap();
            if !book.author.is_empty(){write!(out,"<author><name>{}</name></author>",xml(&book.author)).unwrap();}
            write!(out,"<summary>{}</summary>",xml(&book.description)).unwrap();
            let prefix=format!("{base}/books/{}",book.id);
            out+=&link("http://opds-spec.org/acquisition",mime(&book.format),&format!("{prefix}/content"));
            if book.cover{
                write!(out,r#"<link rel="http://opds-spec.org/image" href="{}"/><link rel="http://opds-spec.org/image/thumbnail" href="{}?thumbnail=true"/>"#,xml(&format!("{prefix}/cover")),xml(&format!("{prefix}/cover"))).unwrap();
            }
            out+="</entry>";
        }
        out+="</feed>";
        response(FEED,out)
    }).await
}
pub async fn search(State(store): State<Store>, headers: HeaderMap) -> Result<Response> {
    let client = Client::from(&headers)?;
    store.work(move |db| client.owner(db)).await?;
    let catalog = match &store.opds_public_url {
        Some(base) => base.clone(),
        None => {
            let host = headers
                .get(header::HOST)
                .and_then(|h| h.to_str().ok())
                .and_then(|v| v.parse::<axum::http::uri::Authority>().ok())
                .filter(|v| !v.as_str().contains('@'))
                .ok_or_else(|| Error::bad("需要目录主机名"))?;
            format!("http://{host}/opds")
        }
    };
    response(
        SEARCH,
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/"><ShortName>Reader RS</ShortName><Description>搜索个人书架的书名和作者</Description><InputEncoding>UTF-8</InputEncoding><Url type="{FEED}" template="{}?search={{searchTerms}}"/></OpenSearchDescription>"#,
            xml(&catalog)
        ),
    )
}
