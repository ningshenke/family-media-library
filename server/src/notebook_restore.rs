use crate::{
    annotations::Style,
    auth::{digest, session, user},
    db::{Error, Result, Store},
    library::available,
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub(crate) fn routes() -> Router<Store> {
    Router::new()
        .route(
            "/notebook-restore.js",
            get(|| async { crate::javascript(include_str!("../../web/notebook-restore.js")) }),
        )
        .route("/api/v1/me/notebook/restore/preview", post(preview))
        .route(
            "/api/v1/me/notebook/restore/locate-bookmark",
            post(crate::search::locate_bookmark),
        )
        .route("/api/v1/me/notebook/restore/apply", post(apply))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Archive {
    format: String,
    version: u32,
    offset_unit: String,
    end_exclusive: bool,
    items: Vec<Value>,
    #[serde(default)]
    bookmarks: Vec<Value>,
    #[serde(default)]
    books: Vec<Value>,
}
#[derive(Clone, Copy)]
enum Section {
    Note,
    Bookmark,
    Review,
}

impl Archive {
    fn records(&self) -> Result<Vec<(Section, &Value)>> {
        if self.format != "reader-rs.annotations"
            || self.version != 1
            || self.offset_unit != "unicode-scalar"
            || !self.end_exclusive
        {
            return Err(Error::bad(
                "请选择书房导出的 v1 JSON，定位单位须为 Unicode 字符",
            ));
        }
        let rows: Vec<_> = self
            .items
            .iter()
            .map(|v| (Section::Note, v))
            .chain(self.bookmarks.iter().map(|v| (Section::Bookmark, v)))
            .chain(
                self.books
                    .iter()
                    .filter(|v| !v["review"].is_null())
                    .map(|v| (Section::Review, v)),
            )
            .collect();
        if rows.len() > 32 {
            return Err(Error::bad("每次最多预览或恢复 32 条记录"));
        }
        Ok(rows)
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Anchor {
    page: u32,
    offset: u32,
    quote: String,
    bookmark_match: Option<crate::search::BookmarkMatch>,
}
enum Content {
    Note {
        anchor: Anchor,
        end: u32,
        style: Style,
        tags: Vec<String>,
    },
    Bookmark(Anchor),
    Review(String),
}
struct Record<'a> {
    book: &'a str,
    content: Content,
    created: Option<i64>,
    updated: Option<i64>,
}
fn timestamp(v: &Value) -> Result<Option<i64>> {
    if v.is_null() {
        return Ok(None);
    }
    v.as_i64()
        .filter(|n| (0..=253402300799).contains(n))
        .map(Some)
        .ok_or_else(|| Error::bad("记录的日期无效"))
}
fn decode<T: serde::de::DeserializeOwned>(raw: &Value) -> Result<T> {
    serde_json::from_value(raw.clone()).map_err(|_| Error::bad("缺少有效的笔记内容或书内位置"))
}
impl<'a> Record<'a> {
    fn parse(section: Section, value: &'a Value) -> Result<Self> {
        let v = if matches!(section, Section::Review) {
            &value["review"]
        } else {
            value
        };
        let field = if matches!(section, Section::Review) {
            "id"
        } else {
            "book"
        };
        let book = value[field]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= 256)
            .ok_or_else(|| Error::bad("缺少有效的书籍内容 ID"))?;
        let created = timestamp(&v["createdAt"])?;
        let updated = timestamp(&v["updatedAt"])?;
        let content = match section {
            Section::Review => {
                let body = v["body"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.chars().count() <= 32000 && !s.contains('\0'))
                    .ok_or_else(|| Error::bad("书评应包含 1 至 32000 字"))?;
                Content::Review(body.to_owned())
            }
            Section::Bookmark => {
                let anchor: Anchor = decode(v)?;
                if anchor.quote.chars().count() > 40 || anchor.quote.contains('\0') {
                    return Err(Error::bad("书签摘录无效"));
                }
                Content::Bookmark(anchor)
            }
            Section::Note => {
                let anchor: Anchor = decode(v)?;
                let end: u32 = decode(&v["endOffset"])?;
                let n = end.saturating_sub(anchor.offset);
                if !(1..=4096).contains(&n)
                    || anchor.quote.chars().count() != n as usize
                    || anchor.quote.contains('\0')
                {
                    return Err(Error::bad("选区与导出的字符范围不一致"));
                }
                let style: Style = decode(v)?;
                let tags = style.normalized_tags()?;
                Content::Note {
                    anchor,
                    end,
                    style,
                    tags,
                }
            }
        };
        Ok(Self {
            book,
            content,
            created,
            updated,
        })
    }

    fn matches_page(&self, db: &Connection) -> Result<bool> {
        let (at, len) = match &self.content {
            Content::Note { anchor, .. } => {
                return Ok(crate::annotations::verified_parts(
                    db,
                    self.book,
                    anchor.page,
                    anchor.offset,
                    &anchor.quote,
                )?
                .is_some());
            }
            Content::Bookmark(anchor) => {
                if let Some(context) = &anchor.bookmark_match
                    && !context.matches(db, self.book, anchor.page, anchor.offset)?
                {
                    return Ok(false);
                }
                (anchor, 40)
            }
            Content::Review(_) => return Ok(true),
        };
        let matched=db.query_row(
            "SELECT ?3<max(1,length(body)) AND substr(body,?3+1,?4)=?5 FROM pages WHERE book=?1 AND number=?2",
            params![self.book,at.page,at.offset,len,at.quote],|r|r.get(0)
        ).optional()?;
        Ok(matched.unwrap_or(false))
    }

    // Only local row identity and revision can authorize replacement. Exported database IDs
    // are meaningful on the originating instance alone.
    fn current(&self, db: &Connection, uid: i64) -> Result<Option<Value>> {
        let row=match &self.content {
            Content::Note{anchor,end,..}=>db.query_row(
                "SELECT id,revision,color,note,tags FROM annotations WHERE user_id=? AND book=? AND page=? AND offset=? AND end_offset=? AND quote=?",
                params![uid,self.book,anchor.page,anchor.offset,end,anchor.quote],|r| {
                    let tags:Vec<String>=crate::metadata::decode(r.get(4)?)?;
                    Ok(json!({"id":r.get::<_,i64>(0)?,"revision":r.get::<_,i64>(1)?,"color":r.get::<_,String>(2)?,"note":r.get::<_,String>(3)?,"tags":tags}))
                }
            ).optional()?,
            Content::Bookmark(at)=>db.query_row(
                "SELECT id,quote FROM bookmarks WHERE user_id=? AND book=? AND page=? AND offset=?",
                params![uid,self.book,at.page,at.offset],|r| Ok(json!({"id":r.get::<_,i64>(0)?,"quote":r.get::<_,String>(1)?}))
            ).optional()?,
            Content::Review(_)=>db.query_row(
                "SELECT revision,body FROM book_reviews WHERE user_id=? AND book=?",params![uid,self.book],
                |r|Ok(json!({"revision":r.get::<_,i64>(0)?,"body":r.get::<_,String>(1)?}))
            ).optional()?,
        };
        Ok(row)
    }
    fn same(&self, local: &Value) -> bool {
        match &self.content {
            Content::Note { style, tags, .. } => {
                local["color"] == style.color
                    && local["note"] == style.note
                    && local["tags"].as_array().is_some_and(|saved| {
                        saved
                            .iter()
                            .map(Value::as_str)
                            .eq(tags.iter().map(|tag| Some(tag.as_str())))
                    })
            }
            Content::Bookmark(at) => local["quote"] == at.quote,
            Content::Review(body) => local["body"] == *body,
        }
    }
    fn write(&self, db: &Connection, uid: i64) -> Result<()> {
        match &self.content {
            Content::Note {
                anchor,
                end,
                style,
                tags,
            } => {
                db.execute("INSERT INTO annotations(user_id,book,page,offset,end_offset,quote,color,note,tags,created_at,updated_at)
                    VALUES(?,?,?,?,?,?,?,?,?,coalesce(?,unixepoch()),coalesce(?,?,unixepoch()))
                    ON CONFLICT(user_id,book,page,offset,end_offset,quote) DO UPDATE SET color=excluded.color,note=excluded.note,
                    tags=excluded.tags,revision=revision+1,updated_at=unixepoch()",
                    params![uid,self.book,anchor.page,anchor.offset,end,anchor.quote,style.color,style.note,serde_json::to_string(tags).map_err(Error::internal)?,self.created,self.updated,self.created])?;
            }
            Content::Bookmark(at) => {
                db.execute("INSERT INTO bookmarks(user_id,book,page,offset,quote,created_at) VALUES(?,?,?,?,?,coalesce(?,unixepoch()))
                    ON CONFLICT(user_id,book,page,offset) DO UPDATE SET quote=excluded.quote",
                    params![uid,self.book,at.page,at.offset,at.quote,self.created])?;
            }
            Content::Review(body) => {
                db.execute("INSERT INTO book_reviews(user_id,book,body,revision,updated_at) VALUES(?,?,?,1,coalesce(?,unixepoch()))
                    ON CONFLICT(user_id,book) DO UPDATE SET body=excluded.body,revision=revision+1,updated_at=unixepoch()",
                    params![uid,self.book,body,self.updated])?;
            }
        }
        Ok(())
    }
}
fn inspect(db: &Connection, uid: i64, section: Section, raw: &Value) -> Result<Value> {
    let record = match Record::parse(section, raw) {
        Ok(record) => record,
        Err(e) => return Ok(json!({"status":"invalid","reason":e.1})),
    };
    if let Err(e) = available(db, uid, record.book) {
        if e.0 == StatusCode::NOT_FOUND {
            return Ok(json!({"status":"unavailable","reason":"当前账号无法打开这本书。"}));
        }
        return Err(e);
    }
    let page = match &record.content {
        Content::Note { anchor, .. } | Content::Bookmark(anchor) => Some(anchor.page),
        Content::Review(_) => None,
    };
    let (title,display_page):(String,Option<u32>) = db.prepare_cached(&format!(
        "{} SELECT b.title,(SELECT j.key FROM epub_layouts e,json_each(e.page_order) j WHERE e.book=b.id AND j.value=?3)
         FROM catalog b WHERE b.id=?2",crate::metadata::CATALOG
    ))?.query_row(params![uid,record.book,page],|r|Ok((r.get(0)?,r.get(1)?)))?;
    if !record.matches_page(db)? {
        return Ok(
            json!({"status":"changed","reason":"书内位置与摘录不符。","title":title,"displayPage":display_page}),
        );
    }
    let current = record.current(db, uid)?;
    let status = match &current {
        None => "new",
        Some(v) if record.same(v) => "same",
        Some(_) => "conflict",
    };
    let group = match section {
        Section::Note => "note",
        Section::Bookmark => "bookmark",
        Section::Review => "review",
    };
    let stamp = digest(
        &serde_json::to_vec(&(uid, group, raw, &current, &title, display_page))
            .map_err(Error::internal)?,
    );
    Ok(
        json!({"status":status,"expected":stamp,"current":current,"title":title,"displayPage":display_page}),
    )
}
async fn preview(
    State(s): State<Store>,
    h: HeaderMap,
    Json(archive): Json<Archive>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction()?;
        let uid = user(&tx, &key)?.id;
        let items = archive
            .records()?
            .into_iter()
            .map(|(section, raw)| inspect(&tx, uid, section, raw))
            .collect::<Result<Vec<_>>>()?;
        Ok(Json(json!({"items":items})))
    })
    .await
}
#[derive(Deserialize)]
struct Choice {
    index: usize,
    expected: String,
    #[serde(default)]
    replace: bool,
}
#[derive(Deserialize)]
struct Apply {
    archive: Archive,
    choices: Vec<Choice>,
}
async fn apply(
    State(s): State<Store>,
    h: HeaderMap,
    Json(input): Json<Apply>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid = user(&tx, &key)?.id;
        let rows = input.archive.records()?;
        if input.choices.is_empty() || input.choices.len() > rows.len() {
            return Err(Error::bad("请勾选要恢复的记录"));
        }
        let mut seen = std::collections::HashSet::new();
        let mut saved = 0;
        for choice in input.choices {
            let &(section, raw) = rows
                .get(choice.index)
                .filter(|_| seen.insert(choice.index))
                .ok_or_else(|| Error::bad("所选记录无效或重复"))?;
            let checked = inspect(&tx, uid, section, raw)?;
            if checked["status"] == "same" {
                continue;
            }
            let can_write =
                checked["status"] == "new" || (checked["status"] == "conflict" && choice.replace);
            if !can_write || checked["expected"] != choice.expected {
                return Err(Error::conflict(
                    "所选记录或书籍已变化，请重新预览。本组更改未写入。",
                ));
            }
            Record::parse(section, raw)?.write(&tx, uid)?;
            saved += 1;
        }
        tx.commit()?;
        Ok(Json(json!({"saved":saved,"unchanged":seen.len()-saved})))
    })
    .await
}
