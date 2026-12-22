use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    metadata::CATALOG,
};

pub(crate) const OWN_BOOK: &str =
    "EXISTS(SELECT 1 FROM book_access WHERE book=b.id AND owner IN(0,?1))
    OR EXISTS(SELECT 1 FROM annotations WHERE user_id=?1 AND book=b.id)
    OR EXISTS(SELECT 1 FROM bookmarks WHERE user_id=?1 AND book=b.id)
    OR EXISTS(SELECT 1 FROM book_reviews WHERE user_id=?1 AND book=b.id AND body<>'')";

// ?1 is the authenticated owner and ?2 is the selected space. Filter before
// pagination, and include review-only books in precisely the same scope.
// An explicit single-book download predates spaces. Sync must receive that
// book's own records even after hiding, or a refresh can drop local notes.
pub(crate) const SCOPE: &str = "(?2=-2 OR (
    (?2=-1) = (b.id IN (SELECT item FROM organizer_omitted WHERE owner=?1 AND kind='books'))
    AND (?2 IN (0,-1) OR b.id IN (SELECT item FROM organizer_members
        WHERE owner=?1 AND kind='books' AND group_id=?2))))";

pub async fn books(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(f): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let tx=db.transaction()?;
        let uid=user(&tx,&key)?.id;
        let scope=f.scope(&tx,uid,false)?;
        let mut data=if let Some(page)=f.pick {
            crate::title_picker::page(&tx,uid,Some(scope),page,&f.q,&f.book)?
        } else {
            let mut stmt=tx.prepare(&format!("{CATALOG} SELECT b.id,b.title,coalesce(r.body<>'',0)
                FROM catalog b LEFT JOIN book_reviews r ON r.user_id=?1 AND r.book=b.id
                WHERE ({OWN_BOOK}) AND {SCOPE} ORDER BY b.title,b.id"))?;
            let rows=stmt.query_map(params![uid,scope],|r| Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"hasReview":r.get::<_,bool>(2)?})))?;
            let books=rows.collect::<rusqlite::Result<Vec<_>>>()?;
            if f.space.is_none() {
                return Ok(Json(json!(books)));
            }
            json!({"books": books})
        };
        let mut groups=tx.prepare("SELECT g.id,g.category,g.name FROM organizer_groups g
            WHERE g.owner=?1 AND g.hidden=0 AND EXISTS (
                SELECT 1 FROM organizer_members m WHERE m.owner=?1 AND m.group_id=g.id
                AND m.kind='books' AND m.item NOT IN (
                    SELECT item FROM organizer_omitted WHERE owner=?1 AND kind='books'))
            ORDER BY g.name,g.id")?;
        let choices=groups.query_map([uid],|r|Ok(json!({
            "id":r.get::<_,i64>(0)?, "category":r.get::<_,String>(1)?, "name":r.get::<_,String>(2)?
        })))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let hidden=tx.query_row("SELECT EXISTS (SELECT 1 FROM organizer_omitted WHERE owner=? AND kind='books')",
            [uid],|r|r.get::<_,bool>(0))?;
        let (revision,_)=crate::file_organizer::settings(&tx,uid)?;
        data["groups"]=json!(choices);
        data["hidden"]=json!(hidden);
        data["revision"]=json!(revision);
        Ok(Json(data))
    }).await
}

fn review(db: &Connection, uid: i64, book: &str) -> Result<Value> {
    let row=db.query_row(&format!("SELECT coalesce(r.body,''), coalesce(r.revision,0),r.updated_at
        FROM books b LEFT JOIN book_reviews r ON r.book=b.id AND r.user_id=?1
        WHERE b.id=?2 AND ({OWN_BOOK})"),params![uid,book],|r| Ok(json!({
            "body":r.get::<_,String>(0)?,"revision":r.get::<_,i64>(1)?,"updatedAt":r.get::<_,Option<i64>>(2)?
        }))).optional()?;
    row.ok_or_else(|| Error(StatusCode::NOT_FOUND, "未找到这本书".into()))
}

pub async fn get_review(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            Ok(Json(review(db, uid, &book)?))
        })
        .await
}

#[derive(Deserialize)]
pub struct Edit {
    body: String,
    revision: i64,
}

pub async fn save_review(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
    Json(edit): Json<Edit>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let body = edit.body.trim();
    if body.chars().count() > 32000 || body.contains('\0') || edit.revision < 0 {
        return Err(Error::bad("书评最多 32000 字，请检查内容及修订号"));
    }
    let body = body.to_owned();
    store.work(move |db| {
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=user(&tx,&key)?.id;
        let current=review(&tx,uid,&book)?;
        if current["body"]==body {return Ok(Json(current));}
        if current["revision"]!=edit.revision {return Err(Error::conflict("书评已在另一端修改，请读取最新版本后再保存"));}
        tx.execute("INSERT INTO book_reviews(user_id,book,body,revision) VALUES(?,?,?,1)
            ON CONFLICT(user_id,book) DO UPDATE SET body=excluded.body,revision=revision+1,updated_at=unixepoch()",params![uid,book,body])?;
        let result=tx.query_row("SELECT revision,updated_at FROM book_reviews WHERE user_id=? AND book=?",params![uid,book],
            |r| Ok(json!({"body":body,"revision":r.get::<_,i64>(0)?,"updatedAt":r.get::<_,i64>(1)?})))?;
        tx.commit()?;
        Ok(Json(result))
    }).await
}

#[derive(Default, Deserialize)]
pub struct Filter {
    #[serde(default)]
    q: String,
    #[serde(default)]
    tag: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    book: String,
    space: Option<String>,
    pick: Option<u32>,
    revision: Option<String>,
    before: Option<String>,
    #[serde(rename = "syncReview")]
    sync_review: Option<u8>,
}
impl Filter {
    fn scope(&self, db: &Connection, uid: i64, exporting: bool) -> Result<i64> {
        if let Some(revision) = &self.revision
            && *revision != crate::file_organizer::settings(db, uid)?.0
        {
            return Err(Error::conflict("文件分组已变更，请重新打开我的笔记。"));
        }
        match self.space.as_deref() {
            None if exporting && !self.book.is_empty() => Ok(-2),
            None | Some("" | "visible") => Ok(0),
            Some("hidden") => Ok(-1),
            Some(s) => s
                .parse::<i64>()
                .ok()
                .filter(|&n| n > 0 || crate::file_organizer::copies::device_group(n))
                .ok_or_else(|| Error::bad("无效的笔记文件分组")),
        }
    }
    fn validate(&self) -> Result<()> {
        if self.q.chars().count() > 128
            || self.tag.chars().count() > 32
            || !matches!(self.kind.as_str(), "" | "note" | "highlight" | "bookmark")
        {
            return Err(Error::bad("无效的笔记筛选条件"));
        }
        Ok(())
    }
    fn cursor(&self) -> Result<(i64, i64, i64)> {
        let Some(value) = &self.before else {
            return Ok((i64::MAX, 1, i64::MAX));
        };
        let tuple = value
            .split(':')
            .map(str::parse::<i64>)
            .collect::<std::result::Result<Vec<_>, _>>()
            .ok();
        match tuple.as_deref() {
            Some(&[time, source, id]) if time >= 0 && (0..=1).contains(&source) && id > 0 => {
                Ok((time, source, id))
            }
            _ => Err(Error::bad("无效的笔记分页位置")),
        }
    }
}

fn entries(db: &Connection, uid: i64, f: &Filter, scope: i64, limit: i64) -> Result<Vec<Value>> {
    let (time, source, id) = if limit < 0 {
        (i64::MAX, 1, i64::MAX)
    } else {
        f.cursor()?
    };
    let mut stmt=db.prepare(&format!("{CATALOG} SELECT n.id,n.book,b.title,n.kind,n.page,n.offset,n.end_offset,n.quote,n.color,n.note,
        n.tags,n.revision,n.created_at,n.updated_at,p.heading,json_extract(b.fields,'$.author'),
        CASE WHEN NOT EXISTS(SELECT 1 FROM book_access WHERE book=n.book AND owner IN(0,?1)) THEN 'unavailable'
             WHEN n.end_offset>length(p.body) THEN 'spanning'
             WHEN substr(p.body,n.offset+1,length(n.quote))=n.quote THEN 'matched' ELSE 'changed' END,
        (SELECT j.key FROM epub_layouts e,json_each(e.page_order) j WHERE e.book=n.book AND j.value=n.page)
        FROM notebook_entries n JOIN catalog b ON b.id=n.book LEFT JOIN pages p ON p.book=n.book AND p.number=n.page
        WHERE n.user_id=?1 AND {SCOPE} AND (?3='' OR n.book=?3) AND (?4='' OR n.kind=?4)
          AND (?5='' OR EXISTS(SELECT 1 FROM json_each(n.tags) WHERE value=?5))
          AND (?6='' OR instr(lower(b.title),lower(?6)) OR instr(lower(n.note),lower(?6)) OR instr(lower(n.quote),lower(?6))
               OR EXISTS(SELECT 1 FROM json_each(n.tags) WHERE instr(lower(value),lower(?6))))
          AND (n.updated_at,n.source,n.id)<(?7,?8,?9)
        ORDER BY n.updated_at DESC,n.source DESC,n.id DESC LIMIT ?10"))?;
    let rows=stmt.query_map(params![uid,scope,f.book,f.kind,f.tag,f.q.trim(),time,source,id,limit],|r|{
        let tags:Vec<String>=crate::metadata::decode(r.get(10)?)?;
        let mut item=json!({"id":r.get::<_,i64>(0)?,"book":r.get::<_,String>(1)?,"title":r.get::<_,String>(2)?,"kind":r.get::<_,String>(3)?,
            "page":r.get::<_,i64>(4)?,"offset":r.get::<_,i64>(5)?,"endOffset":r.get::<_,Option<i64>>(6)?,"quote":r.get::<_,String>(7)?,
            "color":r.get::<_,Option<String>>(8)?,"note":r.get::<_,String>(9)?,"tags":tags,"revision":r.get::<_,Option<i64>>(11)?,
            "createdAt":r.get::<_,i64>(12)?,"updatedAt":r.get::<_,i64>(13)?,"chapter":r.get::<_,Option<String>>(14)?,
            "author":r.get::<_,Option<String>>(15)?,"anchor":r.get::<_,String>(16)?,"displayPage":r.get::<_,Option<i64>>(17)?});
        if item["anchor"]=="spanning" {
            let parts=crate::annotations::verified_parts(db, &r.get::<_,String>(1)?,r.get(4)?,r.get(5)?,&r.get::<_,String>(7)?)?;
            if let Some(parts)=parts {
                item["parts"]=json!(parts);
                item["anchor"]=json!("matched");
            } else {
                item["anchor"]=json!("changed");
            }
        }
        Ok(item)
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub async fn list(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(f): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    f.validate()?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            let scope = f.scope(&tx, uid, false)?;
            let mut rows = entries(&tx, uid, &f, scope, 41)?;
            let next = if rows.len() > 40 {
                rows.pop();
                rows.last().map(|r| {
                    format!(
                        "{}:{}:{}",
                        r["updatedAt"],
                        i32::from(r["kind"] == "bookmark"),
                        r["id"]
                    )
                })
            } else {
                None
            };
            Ok(Json(json!({"items":rows,"next":next})))
        })
        .await
}

pub async fn export(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(f): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    f.validate()?;
    store.work(move |db|{
        let tx=db.transaction()?;let uid=user(&tx,&key)?.id;
        let scope=f.scope(&tx,uid,true)?;
        let rows=entries(&tx,uid,&f,scope,-1)?;
        let mut books=BTreeMap::new();
        for r in &rows {
            let id=r["book"].as_str().unwrap_or_default().to_owned();
            books.entry(id).or_insert_with(|| json!({"id":r["book"],"title":r["title"],"author":r["author"],"review":null}));
        }
        let review_only=f.q.trim().is_empty() && f.tag.is_empty() && f.kind.is_empty();
        let mut stmt=tx.prepare(&format!("{CATALOG} SELECT r.book,b.title,json_extract(b.fields,'$.author'),r.body,r.updated_at
            FROM book_reviews r JOIN catalog b ON b.id=r.book WHERE r.user_id=?1 AND r.body<>'' AND {SCOPE} AND (?3='' OR r.book=?3)"))?;
        let mut reviews=stmt.query(params![uid,scope,f.book])?;
        while let Some(r)=reviews.next()?{
            let id:String=r.get(0)?;
            if review_only || books.contains_key(&id) {
                books.insert(id.clone(),json!({"id":id,"title":r.get::<_,String>(1)?,"author":r.get::<_,Option<String>>(2)?,
                    "review":{"body":r.get::<_,String>(3)?,"updatedAt":r.get::<_,i64>(4)?}}));
            }
        }
        let (marks,notes):(Vec<_>,Vec<_>)=rows.into_iter().partition(|r|r["kind"]=="bookmark");
        let mut output=json!({"format":"reader-rs.annotations","version":1,"offsetUnit":"unicode-scalar","endExclusive":true,
            "items":notes,"bookmarks":marks,"books":books.into_values().collect::<Vec<_>>()});
        // A cleared review still has a revision. Only the single-book sync
        // request needs this state. Leave ordinary archive files unchanged.
        if f.sync_review==Some(1) {
            if scope != -2 || !review_only {
                return Err(Error::bad("请指定要同步的单本书"));
            }
            output["reviewState"]=review(&tx,uid,&f.book)?;
        }
        Ok(Json(output))
    }).await
}
