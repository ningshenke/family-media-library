//! A bounded projection for the notebook and download dialogs. Older callers
//! still receive their original arrays. Both the count and the focused title
//! must obey the same scope as the page, including on a search with no hits.
use crate::{
    db::{Error, Result},
    metadata::CATALOG,
    notebook::{OWN_BOOK, SCOPE},
};
use icu_normalizer::ComposingNormalizer;
use rusqlite::{Connection, params};
use serde_json::{Value, json};

const BATCH: u64 = 40;
const ACCESS: &str = "EXISTS(SELECT 1 FROM book_access WHERE book=b.id AND owner IN(0,?1))";

fn fold(value: &str) -> String {
    ComposingNormalizer::new_nfkc()
        .normalize(value)
        .to_lowercase()
}

// Do not project the full metadata or join progress, covers or chapter lists
// for thousands of unselected books. Read details for at most BATCH + 1 rows
// inside the same transaction as the ordered scan.
pub(crate) fn page(
    db: &Connection,
    uid: i64,
    scope: Option<i64>,
    page: u32,
    query: &str,
    selected: &str,
) -> Result<Value> {
    if query.chars().count() > 128 || selected.len() > 256 {
        return Err(Error::bad("选书关键词最多 128 字，请检查书籍标识。"));
    }
    let normalized = fold(query);
    let terms: Vec<_> = normalized.split_whitespace().collect();
    let access = if scope.is_some() { OWN_BOOK } else { ACCESS };
    let fields = if terms.is_empty() {
        ""
    } else {
        ", b.format, json_extract(b.fields,'$.author'), json_extract(b.fields,'$.series'),
           (SELECT group_concat(value,' ') FROM json_each(b.fields,'$.tags'))"
    };
    let mut scan = db.prepare(&format!(
        "{CATALOG} SELECT b.id,b.title{fields} FROM catalog b
         WHERE ({access}) AND {SCOPE} ORDER BY b.title,b.id"
    ))?;
    let mut info = db.prepare(&format!(
        "{CATALOG} SELECT b.format,b.pages,json_extract(b.fields,'$.author'),
           json_extract(b.fields,'$.series'),coalesce(json_extract(b.fields,'$.tags'),'[]'),
           EXISTS(SELECT 1 FROM book_reviews r WHERE r.user_id=?1 AND r.book=b.id AND r.body<>''),
           EXISTS(SELECT 1 FROM shelf s WHERE s.user_id=?1 AND s.book=b.id)
           FROM catalog b WHERE b.id=?2"
    ))?;
    let mut books = Vec::new();
    let mut chosen = Value::Null;
    let start = u64::from(page) * BATCH;
    let mut total = 0u64;
    let mut rows = scan.query(params![uid, scope.unwrap_or(0)])?;
    while let Some(r) = rows.next()? {
        if !terms.is_empty() {
            let mut corpus = r.get::<_, String>(1)?;
            for n in 2..=5 {
                if let Some(part) = r.get::<_, Option<String>>(n)? {
                    corpus.push(' ');
                    corpus.push_str(&part);
                }
            }
            let text = fold(&corpus);
            if !terms.iter().all(|t| text.contains(t)) {
                continue;
            }
        }
        let in_page = (start..start + BATCH).contains(&total);
        total += 1;
        if !in_page && selected.is_empty() {
            continue;
        }
        let id = r.get::<_, String>(0)?;
        if !in_page && id != selected {
            continue;
        }
        let mut book = info.query_row(params![uid, id], |row| {
            let tags: Value = crate::metadata::decode(row.get(4)?)?;
            Ok(json!({
                "id":id,"title":r.get::<_,String>(1)?,
                "format":row.get::<_,String>(0)?,"pages":row.get::<_,u32>(1)?,
                "metadata":{"author":row.get::<_,Option<String>>(2)?,
                    "series":row.get::<_,Option<String>>(3)?,"tags":tags},
                "hasReview":row.get::<_,bool>(5)?,"onShelf":row.get::<_,bool>(6)?
            }))
        })?;
        if scope.is_none() {
            book["cover"] = json!(crate::covers::state(db, uid, &id)?);
        }
        if in_page {
            books.push(book);
        } else {
            chosen = book;
        }
    }
    Ok(json!({"books":books,"selected":chosen,"page":page,"pageSize":BATCH,"total":total}))
}

#[cfg(test)]
mod tests {
    use super::fold;

    #[test]
    fn title_terms_normalize_like_the_download_search() {
        assert_eq!(fold("Ｅ\u{301}ＣＯＬＥ　拾光１２"), "école 拾光12");
    }
}
