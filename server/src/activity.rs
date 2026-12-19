use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const DAY: i64 = 86_400_000;
#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Reading,
    Video,
    Audiobook,
    Music,
}

#[derive(Clone, Copy, Deserialize)]
pub struct Span {
    start: i64,
    end: i64,
}

#[derive(Deserialize)]
struct Entry {
    kind: Kind,
    work: String,
    #[serde(flatten)]
    span: Span,
}

#[derive(Deserialize)]
pub struct Batch {
    owner: String,
    entries: Vec<Entry>,
}

fn save(db: &Connection, uid: i64, kind: Kind, work: &str, s: Span, now: i64) -> Result<()> {
    if s.start <= 0 || s.end <= s.start || s.end > now + 120_000 || s.end - s.start > 120_000 {
        return Err(Error::bad("计时区间无效，请核对设备时间"));
    }
    let mut start = s.start;
    while start < s.end {
        let day = start / DAY;
        let end = s.end.min((day + 1) * DAY);
        let args = params![uid, day, kind as u8, work, start, end];
        let (lo, hi, contains): (Option<i64>, Option<i64>, bool) = db.prepare_cached(
            "SELECT min(start_ms),max(end_ms),coalesce(max(start_ms<=?5 AND end_ms>=?6),0)
             FROM activity_intervals WHERE user_id=?1 AND day=?2 AND kind=?3 AND work=?4 AND end_ms>=?5 AND start_ms<=?6"
        )?.query_row(args, |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        if !contains {
            db.prepare_cached("DELETE FROM activity_intervals WHERE user_id=? AND day=? AND kind=? AND work=? AND end_ms>=? AND start_ms<=?")?.execute(args)?;
            let first = start.min(lo.unwrap_or(start));
            let last = end.max(hi.unwrap_or(end));
            db.prepare_cached("INSERT INTO activity_intervals VALUES(?,?,?,?,?,?)")?
                .execute(params![uid, day, kind as u8, work, first, last])?;
        }
        start = end;
    }
    Ok(())
}

fn accessible(db: &Connection, uid: i64, kind: Kind, work: &str) -> Result<bool> {
    let sql = match kind {
        Kind::Reading => "SELECT 1 FROM book_access WHERE owner IN(0,?1) AND book=?2",
        Kind::Video => {
            "SELECT 1 FROM video_catalog v WHERE id=?2 AND (EXISTS(SELECT 1 FROM video_files WHERE video=v.id) OR EXISTS(SELECT 1 FROM video_progress WHERE video=v.id AND user_id=?1))"
        }
        Kind::Music | Kind::Audiobook => {
            return Ok(db
                .prepare_cached(
                    "SELECT 1 FROM audio_chapters WHERE book=? AND available AND is_music=?",
                )?
                .exists(params![work, kind == Kind::Music])?);
        }
    };
    Ok(db.prepare_cached(sql)?.exists(params![uid, work])?)
}

pub async fn record(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<Batch>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    if input.entries.is_empty() || input.entries.len() > 64 {
        return Err(Error::bad("每批可上报 1 至 64 段时长"));
    }
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let actor = user(&tx, &key)?;
            let uid = actor.id;
            let instance: String = tx.query_row(
                "SELECT value FROM instance_identity WHERE singleton=1",
                [],
                |r| r.get(0),
            )?;
            if input.owner != format!("{instance}/{uid}") {
                return Err(Error::conflict("计时记录属于其他实例或账号"));
            }
            let now = now_ms(&tx)?;
            let mut unavailable = 0;
            let mut deferred_nas = Vec::new();
            for (index,e) in input.entries.iter().enumerate() {
                let kind = if e.work.len() > 200 {
                    None
                } else if let Some(id) = e.work.strip_prefix("nas/") {
                    let work = crate::openlist::activity_work(&tx, uid, actor.admin, id,false)?;
                    if work.is_none() {deferred_nas.push(index);}
                    match (work.as_ref().map(|(_, kind)| kind.as_str()), e.kind) {
                        (Some("film" | "series"), Kind::Video) => Some(Kind::Video),
                        (Some("album"), Kind::Music | Kind::Audiobook) => Some(Kind::Music),
                        (Some("audiobook"), Kind::Music | Kind::Audiobook) => Some(Kind::Audiobook),
                        _ => None,
                    }
                } else {
                    accessible(&tx, uid, e.kind, &e.work)?.then_some(e.kind)
                };
                if let Some(kind) = kind {
                    save(&tx, uid, kind, &e.work, e.span, now)?;
                } else {
                    unavailable += 1;
                }
            }
            tx.commit()?;
            Ok(Json(
                json!({"unavailable":unavailable,"nasActivityVersion":1,"deferredNas":deferred_nas}),
            ))
        })
        .await
}

fn now_ms(db: &Connection) -> Result<i64> {
    Ok(db.query_row(
        "SELECT CAST(unixepoch('subsec')*1000 AS INTEGER)",
        [],
        |r| r.get(0),
    )?)
}

#[derive(Deserialize)]
pub struct AudioBatch {
    spans: Vec<Span>,
    part: Option<String>,
}
pub(crate) fn music_time(db: &Connection, uid: i64, book: &str, input: AudioBatch) -> Result<()> {
    audio_time(db, uid, book, input, Kind::Music)
}
pub(crate) fn nas_audio_time(
    db: &Connection,
    uid: i64,
    work: &str,
    music: bool,
    input: AudioBatch,
) -> Result<()> {
    audio_time(
        db,
        uid,
        &format!("nas/{work}"),
        input,
        if music { Kind::Music } else { Kind::Audiobook },
    )
}
pub(crate) fn reading_time(db: &Connection, uid: i64, book: &str, input: AudioBatch) -> Result<()> {
    audio_time(db, uid, book, input, Kind::Reading)
}
fn audio_time(db: &Connection, uid: i64, book: &str, input: AudioBatch, kind: Kind) -> Result<()> {
    if input.spans.is_empty() || input.spans.len() > 64 {
        return Err(Error::bad("无效的朗读时段"));
    }
    let now = now_ms(db)?;
    for span in input.spans {
        save(db, uid, kind, book, span, now)?;
    }
    Ok(())
}
pub async fn listen(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<AudioBatch>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    if input.spans.is_empty() || input.spans.len() > 64 {
        return Err(Error::bad("无效收听记录"));
    }
    store
        .work(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let (uid, book) = if let Some(work) =
                crate::audiobooks::group::work(&tx, &key, input.part.as_deref())?
            {
                if input.part.is_none() {
                    return Err(Error::bad("缺少连听章节"));
                }
                work
            } else {
                crate::audiobooks::listener(&tx, &key)?
            };
            let music: bool = tx
                .prepare_cached("SELECT 1 FROM music_albums WHERE book=?")?
                .exists([&book])?;
            let now = now_ms(&tx)?;
            for span in input.spans {
                save(
                    &tx,
                    uid,
                    if music { Kind::Music } else { Kind::Audiobook },
                    &book,
                    span,
                    now,
                )?
            }
            tx.commit()?;
            Ok(Json(json!({"saved":true})))
        })
        .await
}

#[derive(Deserialize)]
pub struct Range {
    edges: Vec<i64>,
    kinds: Vec<Kind>,
    #[serde(default)]
    works: bool,
    #[serde(default)]
    users: bool,
}

fn title(
    db: &Connection,
    uid: i64,
    admin: bool,
    kind: i64,
    work: &str,
) -> Result<(String, String)> {
    if let Some(id) = work.strip_prefix("nas/") {
        let current = crate::openlist::activity_work(db, uid, admin, id, true)?;
        let title = current
            .map(|(title, _)| title)
            .unwrap_or_else(|| "已不可访问的家庭存储作品".into());
        return Ok((work.to_owned(), title));
    }
    let value=match kind {
        0=>if accessible(db,uid,Kind::Reading,work)? {Some((work.to_owned(),crate::metadata::effective_title(db,uid,work)?))}else{None},
        1=>db.prepare_cached("SELECT coalesce(series_key,id),coalesce(series,title) FROM video_catalog WHERE id=?")?
            .query_row([work],|r|Ok((r.get(0)?,r.get(1)?))).optional()?,
        _=>db.prepare_cached("SELECT id,title FROM audio_books WHERE id=?")?.query_row([work],|r|Ok((r.get(0)?,r.get(1)?))).optional()?
    };
    Ok(value.unwrap_or_else(|| (work.to_owned(), "已移出目录的作品".into())))
}

pub async fn summary(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(q): Json<Range>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    if q.edges.len() < 2
        || q.edges.len() > 370
        || q.edges[0] < 0
        || !q.edges.windows(2).all(|p| p[1] > p[0])
        || q.edges.last().unwrap() - q.edges[0] > DAY * 366 * 6
        || q.kinds.is_empty()
        || q.kinds.len() > 4
    {
        return Err(Error::bad("请选择有效的时段和活动类型"));
    }
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let actor = user(&tx, &key)?;
            if q.users {
                actor.require_admin()?;
            }
            report(&tx, actor.id, actor.admin, &q)
        })
        .await
}

fn report(tx: &Connection, uid: i64, admin: bool, q: &Range) -> Result<Json<Value>> {
    let mask = q.kinds.iter().fold(0_u8, |v, k| v | (1 << (*k as u8)));
    let first = q.edges[0];
    let last = *q.edges.last().unwrap();
    // UTC days bound the indexed scan. The client supplies local calendar boundaries for DST.
    let scope = if q.users {
        "?5 IS NOT NULL"
    } else {
        "user_id=?5"
    };
    let mut query=tx.prepare(&format!("SELECT user_id,kind,work,max(start_ms,?1),min(end_ms,?2) FROM activity_intervals
            WHERE day BETWEEN ?3 AND ?4 AND end_ms>?1 AND start_ms<?2 AND {scope} AND ((1<<kind)&?6)!=0
            ORDER BY user_id,start_ms,end_ms"))?;
    let mut rows = query.query(params![
        first,
        last,
        first / DAY,
        (last - 1) / DAY,
        uid,
        mask
    ])?;
    let mut buckets = vec![0_i64; q.edges.len() - 1];
    let mut people = BTreeMap::<i64, i64>::new();
    let mut titles = BTreeMap::new();
    let mut works = BTreeMap::<(i64, String, String), (i64, i64)>::new();
    let mut previous = None;
    let mut covered = 0;
    while let Some(row) = rows.next()? {
        let account = row.get(0)?;
        let start: i64 = row.get(3)?;
        let end: i64 = row.get(4)?;
        if previous != Some(account) {
            previous = Some(account);
            covered = first;
        }
        let mut cursor = start.max(covered);
        if account == uid && q.works {
            let kind: i64 = row.get(1)?;
            let work: String = row.get(2)?;
            let group = match titles.entry((kind, work)) {
                std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
                std::collections::btree_map::Entry::Vacant(e) => {
                    let name = title(tx, uid, admin, kind, &e.key().1)?;
                    e.insert((kind, name.0, name.1))
                }
            };
            let (time, until) = works.entry(group.clone()).or_default();
            *time += (end - start.max(*until)).max(0);
            *until = (*until).max(end);
        }
        if end <= cursor {
            continue;
        }
        covered = end;
        if q.users {
            *people.entry(account).or_default() += end - cursor;
        }
        if account != uid {
            continue;
        }
        let mut n = q.edges.partition_point(|&v| v <= cursor) - 1;
        while cursor < end {
            let stop = end.min(q.edges[n + 1]);
            buckets[n] += stop - cursor;
            cursor = stop;
            n += 1;
        }
    }
    let mut items: Vec<_> = works
        .into_iter()
        .map(|((kind, id, title), (ms, _))| {
            let channel = ["reading", "video", "audiobook", "music"][kind as usize];
            json!({"kind":channel,"id":id,"title":title,"ms":ms})
        })
        .collect();
    items.sort_by_key(|v| std::cmp::Reverse(v["ms"].as_i64()));
    let mut users = Vec::new();
    if q.users {
        let mut stmt = tx.prepare("SELECT id,name FROM users ORDER BY name")?;
        let mut all = stmt.query([])?;
        while let Some(r) = all.next()? {
            let id: i64 = r.get(0)?;
            users.push(
                json!({"name":r.get::<_,String>(1)?,"ms":people.get(&id).copied().unwrap_or(0)}),
            );
        }
    }
    Ok(Json(json!({"buckets":buckets,"works":items,"users":users})))
}
