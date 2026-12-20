//! Personal series artwork points to an existing book. Never copy the image or
//! change a shared cover, shelf membership, or reading position.
use super::{Series, groups};
use crate::{
    auth::{preference_owner, session, user},
    db::{Error, Result, Store},
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Serialize)]
pub(super) struct Jacket {
    owner: String,
    revision: String,
    pub(super) book: Option<String>,
    #[serde(skip)]
    original: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    owner: String,
    folder: String,
    revision: String,
    // Require explicit null to reset. A missing field is an invalid request.
    #[serde(deserialize_with = "Option::deserialize")]
    book: Option<String>,
}

// Keep the personal jacket across a rename. A manual collection can
// never adopt or overwrite a jacket belonging to an automatic directory.
fn key(group: &Series) -> &str {
    if group.folder.starts_with('/') {
        group.folder.rsplit_once('/').unwrap().0
    } else {
        &group.folder
    }
}
// If a directory disappeared, a single moved file or an ambiguous duplicate
// cannot identify its replacement. Reading the catalog never writes a rebind.
pub(super) fn attach(db: &Connection, uid: i64, groups: &mut [Series]) -> Result<()> {
    let owner = preference_owner(db, uid)?;
    let folders: HashMap<_, _> = groups
        .iter()
        .enumerate()
        .map(|(i, group)| (key(group), i))
        .collect();
    let mut by_book = HashMap::<&str, HashSet<usize>>::new();
    for (i, group) in groups.iter().enumerate() {
        if group.folder.starts_with('/') {
            continue;
        }
        for item in &group.chapters {
            by_book.entry(&item.book).or_default().insert(i);
        }
    }
    let mut jackets: Vec<_> = groups
        .iter()
        .map(|_| Jacket {
            owner: owner.clone(),
            revision: String::new(),
            book: None,
            original: None,
        })
        .collect();
    let mut moved = HashMap::new();
    let mut stmt =
        db.prepare("SELECT folder,book,companion,revision FROM comic_jackets WHERE user_id=?")?;
    let mut rows = stmt.query([uid])?;
    while let Some(row) = rows.next()? {
        let folder: String = row.get(0)?;
        let book: String = row.get(1)?;
        let source = by_book.get(book.as_str());
        let mut jacket = Jacket {
            owner: owner.clone(),
            revision: row.get(3)?,
            book: None,
            original: Some(folder.clone()),
        };
        if let Some(&i) = folders.get(folder.as_str()) {
            if groups[i].chapters.iter().any(|ch| ch.book == book) {
                jacket.book = Some(book);
            }
            jackets[i] = jacket;
        } else if !folder.starts_with('/')
            && let (Some(source), Some(other)) = (source, row.get::<_, Option<String>>(2)?)
            && let Some(also) = by_book.get(other.as_str())
        {
            let mut candidates = source.intersection(also);
            if let (Some(&i), None) = (candidates.next(), candidates.next()) {
                jacket.book = Some(book);
                // Don't pick arbitrarily when two old folders have merged.
                moved
                    .entry(i)
                    .and_modify(|slot| *slot = None)
                    .or_insert(Some(jacket));
            }
        }
    }
    for (i, candidate) in moved {
        if jackets[i].original.is_none()
            && let Some(jacket) = candidate
        {
            jackets[i] = jacket;
        }
    }
    for (group, jacket) in groups.iter_mut().zip(jackets) {
        group.jacket = Some(jacket);
    }
    Ok(())
}

pub async fn save(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(change): Json<Choice>,
) -> Result<Json<bool>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let uid = user(&tx, &key)?.id;
            if preference_owner(&tx, uid)? != change.owner {
                return Err(Error::conflict("家庭库或账号已切换，请重新登录。"));
            }
            crate::file_organizer::browse(&tx, uid)?;
            let mut catalog = groups(&tx, uid, None, false)?;
            attach(&tx, uid, &mut catalog)?;
            let group = catalog
                .into_iter()
                .find(|s| s.folder == change.folder)
                .ok_or_else(|| Error::conflict("漫画目录已变化，请刷新后再选择。"))?;
            let jacket_key = self::key(&group).to_owned();
            let current = group
                .jacket
                .ok_or_else(|| Error::internal("missing series choice"))?;
            if change.revision != current.revision {
                return Err(Error::conflict("其他设备已修改封面，请刷新后再选择。"));
            }
            if let Some(book) = &change.book
                && !group.chapters.iter().any(|c| &c.book == book)
            {
                return Err(Error::conflict(
                    "这份文件已不在本套漫画中，请刷新后再选择。",
                ));
            }
            if let Some(folder) = current.original {
                tx.execute(
                    "DELETE FROM comic_jackets WHERE user_id=? AND folder=?",
                    params![uid, folder],
                )?;
            }
            if let Some(book) = change.book {
                let companion = group
                    .chapters
                    .iter()
                    .find(|c| c.number.is_some() && c.book != book)
                    .map(|c| &c.book);
                tx.execute(
                    "INSERT INTO comic_jackets(user_id,folder,book,companion,revision)
                VALUES(?,?,?,?,lower(hex(randomblob(16))))",
                    params![uid, jacket_key, book, companion],
                )?;
            }
            tx.commit()?;
            Ok(Json(true))
        })
        .await
}
