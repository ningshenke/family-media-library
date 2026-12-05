use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Videos,
    Music,
    Audiobooks,
}
impl Kind {
    fn key(&self) -> &'static str {
        match self {
            Self::Videos => "videos",
            Self::Music => "music",
            Self::Audiobooks => "audiobooks",
        }
    }
}

#[derive(Default, Deserialize)]
pub struct Filter {
    kind: Option<Kind>,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    q: String,
    #[serde(default)]
    after: String,
}
pub async fn list(
    State(store): State<Store>,
    h: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    store.work(move|db|{
        user(db,&key)?.require_admin()?;
        if filter.q.chars().count()>160 || filter.after.len()>96 {return Err(Error::bad("检索范围无效"))}
        let mut stmt=db.prepare("SELECT m.kind,m.item,m.title,m.collection,m.path,m.size,
             EXISTS(SELECT 1 FROM original_jobs j WHERE j.kind=m.kind AND j.item=m.item AND j.state='trashed')
             FROM missing_media m LEFT JOIN archived_media a ON a.kind=m.kind AND a.item=m.item
             WHERE (a.item IS NOT NULL)=?1 AND (?2 IS NULL OR m.kind=?2)
             AND (m.kind||'/'||m.item)>?3 AND (?4='' OR m.item=?4 OR instr(lower(m.title||' '||m.collection||' '||m.path),lower(?4))>0)
             ORDER BY m.kind||'/'||m.item LIMIT 41")?;
        let rows=stmt.query_map(params![filter.archived,filter.kind.as_ref().map(Kind::key),filter.after,filter.q.trim()],|r|
            Ok(json!({"kind":r.get::<_,String>(0)?,"id":r.get::<_,String>(1)?,"title":r.get::<_,String>(2)?,
                "collection":r.get::<_,String>(3)?,"path":r.get::<_,String>(4)?,"size":r.get::<_,i64>(5)?,"trashed":r.get::<_,bool>(6)?})))?;
        let mut items=rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let next=if items.len()>40 {
            items.pop();
            items.last().and_then(|r| Some(format!("{}/{}",r["kind"].as_str()?,r["id"].as_str()?)))
        } else {None};
        Ok(Json(json!({"items":items,"next":next})))
    }).await
}

#[derive(Deserialize)]
struct Item {
    kind: Kind,
    id: String,
}
#[derive(Deserialize)]
pub struct Change {
    archived: bool,
    items: Vec<Item>,
}
pub async fn change(
    State(store): State<Store>,
    h: HeaderMap,
    Json(input): Json<Change>,
) -> Result<StatusCode> {
    let key = session(&h)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            if input.items.is_empty() || input.items.len() > 100 {
                return Err(Error::bad("一次请选择 1 至 100 项"));
            }
            for item in input.items {
                let kind = item.kind.key();
                if !tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM missing_media WHERE kind=? AND item=?)",
                    params![kind, item.id],
                    |r| r.get::<_, bool>(0),
                )? {
                    return Err(Error::conflict("部分原件已找回或索引已变化，请刷新后重选"));
                }
                if input.archived {
                    tx.execute(
                        "INSERT OR IGNORE INTO archived_media(kind,item) VALUES(?,?)",
                        params![kind, item.id],
                    )?;
                } else {
                    tx.execute(
                        "DELETE FROM archived_media WHERE kind=? AND item=?",
                        params![kind, item.id],
                    )?;
                }
            }
            tx.commit()?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}
