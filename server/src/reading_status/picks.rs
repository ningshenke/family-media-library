//! Each bit names one eligible file in a stable per-account ID order. A page
//! carries only the mapping for the files it displays. Never decode a draft
//! against a different index, even after a restart or a change of permissions.
use super::volumes::fold;
use crate::{
    auth::{session, user},
    browse::ShelfAction,
    db::{Error, Result, Store},
    metadata::CATALOG,
};
use axum::{Json, extract::State, http::HeaderMap};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, TransactionBehavior};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

const REVIEW_SIZE: usize = 60;
const STALE: &str = "可选书目已变化，请取消批量操作后重新选择。";

pub(super) struct Index {
    ids: Vec<String>,
    revision: String,
}

impl Index {
    pub(super) fn load(
        db: &Connection,
        uid: i64,
        remove: bool,
        expected: Option<&str>,
    ) -> Result<Self> {
        // The caller installs the hidden-file views in this transaction.
        // Use the same access predicate for counts, chapter slots and writes.
        let mut q = db.prepare(
            "SELECT b.id FROM books b
          WHERE EXISTS(SELECT 1 FROM book_access WHERE book=b.id AND owner IN(0,?1))
            AND EXISTS(SELECT 1 FROM shelf WHERE user_id=?1 AND book=b.id)=?2
          ORDER BY b.id COLLATE BINARY",
        )?;
        let mut hash = Sha256::new();
        hash.update(b"shelf-picks-v1");
        hash.update(uid.to_le_bytes());
        hash.update([u8::from(remove)]);
        let ids = q
            .query_map((uid, remove), |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for id in &ids {
            hash.update((id.len() as u64).to_le_bytes());
            hash.update(id.as_bytes());
        }
        let revision = hex::encode(hash.finalize());
        if expected.is_some_and(|old| old != revision) {
            return Err(Error::conflict(STALE));
        }
        Ok(Self { ids, revision })
    }

    fn slot(&self, id: &str) -> Option<usize> {
        self.ids
            .binary_search_by(|candidate| candidate.as_str().cmp(id))
            .ok()
    }
    fn empty(&self) -> Vec<u8> {
        vec![0; self.ids.len().div_ceil(8)]
    }
    fn decode(&self, encoded: &str) -> Result<Vec<u8>> {
        let invalid = || Error::bad("选书范围无效，请重新选择。");
        let bits = STANDARD.decode(encoded).map_err(|_| invalid())?;
        let n = self.ids.len();
        if bits.len() != n.div_ceil(8) || (!n.is_multiple_of(8) && bits[n / 8] >> (n % 8) != 0) {
            return Err(invalid());
        }
        Ok(bits)
    }
    pub(super) fn page<'a>(
        &self,
        db: &Connection,
        matches: impl Iterator<Item = &'a str>,
    ) -> Result<Value> {
        let mut bits = self.empty();
        for id in matches {
            if let Some(i) = self.slot(id) {
                bits[i / 8] |= 1 << (i % 8);
            }
        }
        let mut slots = HashMap::new();
        let mut q = db.prepare("SELECT id FROM volume_books")?;
        for id in q.query_map([], |r| r.get::<_, String>(0))? {
            let id = id?;
            if let Some(i) = self.slot(&id) {
                slots.insert(id, i);
            }
        }
        Ok(
            json!({"revision":self.revision,"size":self.ids.len(),"matches":STANDARD.encode(bits),"slots":slots}),
        )
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    action: ShelfAction,
    revision: String,
    bits: String,
}

impl Draft {
    fn load(&self, db: &Connection, uid: i64) -> Result<(Index, Vec<u8>)> {
        let index = Index::load(
            db,
            uid,
            self.action == ShelfAction::Remove,
            Some(&self.revision),
        )?;
        let bits = index.decode(&self.bits)?;
        Ok((index, bits))
    }
}

pub async fn commit(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(draft): Json<Draft>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            crate::file_organizer::browse(&tx, uid)?;
            let (index, bits) = draft.load(&tx, uid)?;
            let mut changed = 0;
            {
                let mut write = tx.prepare(match draft.action {
                    ShelfAction::Add => "INSERT INTO shelf(user_id,book) VALUES(?,?)",
                    ShelfAction::Remove => "DELETE FROM shelf WHERE user_id=? AND book=?",
                })?;
                for (i, id) in index.ids.iter().enumerate() {
                    if bits[i / 8] & (1 << (i % 8)) != 0 {
                        if write.execute((uid, id))? != 1 {
                            return Err(Error::conflict(STALE));
                        }
                        changed += 1;
                    }
                }
            }
            if changed == 0 {
                return Err(Error::bad("请先选择要整理的书。"));
            }
            tx.commit()?;
            Ok(Json(json!({"changed":changed,"applied":changed})))
        })
        .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Review {
    draft: Draft,
    query: String,
    offset: u32,
}

pub async fn review(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(review): Json<Review>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    if review.query.chars().count() > 512 {
        return Err(Error::bad("查找关键词过长。"));
    }
    store.work(move|db|{
        let tx=db.transaction()?;
        let uid=user(&tx,&key)?.id;
        crate::file_organizer::browse(&tx,uid)?;
        let (index,bits)=review.draft.load(&tx,uid)?;
        let groups=crate::comic_series::home_gallery(&tx,uid)?;
        let mut issues=HashMap::new();
        let mut previews=HashSet::new();
        for group in &groups{
            if let Some(preview)=group.preview.as_deref(){previews.insert(preview);}
            for c in &group.chapters{
                issues.insert(c.book.as_str(),(group,c));
            }
        }
        let mut q=tx.prepare(&format!("{CATALOG} SELECT b.title,b.format,b.pages,json_extract(b.fields,'$.author') FROM catalog b WHERE b.id=?"))?;
        let key=fold(&review.query);
        let number=key.strip_prefix('第').unwrap_or(&key);
        let number=number.strip_suffix(['话','話','回']).unwrap_or(number);
        let number=number.parse::<u32>().ok();
        let start=review.offset as usize;
        let mut matched=index.empty();
        let mut rows=Vec::new();
        let mut total=0;
        for (i,id) in index.ids.iter().enumerate(){
            if bits[i/8]&(1<<(i%8))==0 {continue}
            let on_page=total>=start && rows.len()<REVIEW_SIZE;
            if on_page || !key.is_empty(){
                let (name,detail,issue)=q.query_row([id],|r|{
                    let format=r.get::<_,String>(1)?.to_uppercase();
                    let pages=r.get::<_,u32>(2)?;
                    let info=format!("{format} · {pages} 页");
                    if let Some((group,c))=issues.get(id.as_str()){
                        let name=format!("{} · {}",group.name(),c.label);
                        let detail=if group.name()==group.folder{info}else{group.folder.clone()};
                        return Ok((name,detail,c.number));
                    }
                    let mut name=r.get::<_,String>(0)?;
                    if previews.contains(id.as_str()){name.push_str(" · 分话首图");}
                    let detail=match r.get::<_,Option<String>>(3)?{
                        Some(author) if !author.is_empty()=>format!("{author} · {info}"),
                        _=>info,
                    };
                    Ok((name,detail,None))
                })?;
                let matches=match (number,issue){
                    (Some(n),Some(issue))=>n==issue,
                    _=>key.is_empty() || fold(&format!("{name}{detail}")).contains(&key)
                };
                if !matches{continue}
                if on_page{rows.push(json!({"id":i,"name":name,"detail":detail}));}
            }
            matched[i/8]|=1<<(i%8);
            total+=1;
        }
        Ok(Json(json!({"rows":rows,"total":total,"matches":STANDARD.encode(matched)})))
    }).await
}
