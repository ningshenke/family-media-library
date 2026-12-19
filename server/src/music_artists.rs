use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
    music_lists::LIMIT,
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

// Use the corrected credit first. Only fall back to a real album-artist tag,
// never to the scanner's synthetic "群星" for a mixed compilation.
pub(crate) const CREDITS: &str = "WITH credits AS (
    SELECT c.id,c.book,c.title,c.album,c.date,c.disc,c.track,c.ordinal,c.mime,c.available,b.title AS original,
           coalesce(nullif(trim(c.artist),''),trim(json_extract(t.tags,'$.albumArtist')),'') AS credit
    FROM audio_display c JOIN audio_books b ON b.id=c.book
    LEFT JOIN music_tags t ON t.chapter=c.id
    WHERE c.is_music
)";

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Search {
    q: String,
    offset: u32,
}

pub async fn list(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(search): Query<Search>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let configured = store.music.is_some();
    if search.q.len() > 600 {
        return Err(Error::bad("搜索词过长"));
    }
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            crate::file_organizer::browse(db, uid)?;
            let mut q = db.prepare(&format!(
                "{CREDITS}
            SELECT min(credit),count(*),count(DISTINCT book),min(id)
            FROM credits
            WHERE available AND instr(lower(coalesce(nullif(credit,''),'未标注艺人')),lower(?1))>0
            GROUP BY credit COLLATE NOCASE
            ORDER BY min(credit)='',count(*) DESC,min(credit) COLLATE NOCASE
            LIMIT 49 OFFSET ?2"
            ))?;
            let mut artists = q
                .query_map(params![search.q.trim(), search.offset], |r| {
                    Ok(json!({
                        "name":r.get::<_,String>(0)?, "tracks":r.get::<_,u32>(1)?,
                        "albums":r.get::<_,u32>(2)?, "cover":r.get::<_,String>(3)?
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let next = if artists.len() > 48 {
                artists.pop();
                search.offset.checked_add(48)
            } else {
                None
            };
            Ok(Json(
                json!({"configured":configured,"artists":artists,"limit":LIMIT,"next":next}),
            ))
        })
        .await
}

#[derive(Deserialize, Serialize)]
pub struct Filter {
    name: String,
    #[serde(default)]
    book: String,
    #[serde(default)]
    q: String,
    #[serde(default)]
    offset: u32,
}

#[derive(Serialize)]
struct Song {
    id: String,
    book: String,
    title: String,
    album: String,
    date: String,
    disc: u32,
    track: u32,
    artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    original: Option<String>,
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Sort {
    #[default]
    Title,
    Album,
    Artist,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Library {
    q: String,
    offset: u32,
    sort: Sort,
}

impl Library {
    fn songs(&self, db: &Connection) -> Result<(Vec<Song>, u32)> {
        page(db, None, "", &self.q, self.offset, self.sort)
    }
}

impl Filter {
    fn songs(&self, db: &Connection) -> Result<(Vec<Song>, u32)> {
        page(
            db,
            Some(&self.name),
            &self.book,
            &self.q,
            self.offset,
            Sort::Album,
        )
    }
}

// An empty credit is a real artist filter. Only the songs tab spans all artists.
fn page(
    db: &Connection,
    credit: Option<&str>,
    book: &str,
    term: &str,
    offset: u32,
    sort: Sort,
) -> Result<(Vec<Song>, u32)> {
    if credit.is_some_and(|s| s.len() > 2000)
        || book.len() > 128
        || term.len() > 600
        || !(offset as usize).is_multiple_of(LIMIT)
    {
        return Err(Error::bad("歌曲筛选条件无效"));
    }
    let order = match sort {
        Sort::Title => "title COLLATE NOCASE,credit COLLATE NOCASE,",
        Sort::Artist => "credit='',credit COLLATE NOCASE,",
        Sort::Album => "",
    };
    let mut q=db.prepare(&format!(
        "{CREDITS}
        SELECT id,book,title,album,date,disc,track,credit,count(*) OVER(),original
        FROM credits WHERE available AND (?1 IS NULL OR credit=?1 COLLATE NOCASE) AND (?2='' OR book=?2)
        AND (?3='' OR instr(lower(title||' '||album||' '||original||' '||date),lower(?3))>0
            OR (?1 IS NULL AND instr(lower(coalesce(nullif(credit,''),'未标注艺人')),lower(?3))>0))
        ORDER BY {order}original COLLATE NOCASE,book,ordinal,id LIMIT ?4 OFFSET ?5"
    ))?;
    let mut total = 0;
    let songs = q
        .query_map(
            params![credit, book, term.trim(), LIMIT as i64, offset],
            |r| {
                total = r.get(8)?;
                Ok(Song {
                    id: r.get(0)?,
                    book: r.get(1)?,
                    title: r.get(2)?,
                    album: r.get(3)?,
                    date: r.get(4)?,
                    disc: r.get(5)?,
                    track: r.get(6)?,
                    artist: r.get(7)?,
                    original: if credit.is_none() {
                        Some(r.get(9)?)
                    } else {
                        None
                    },
                })
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if songs.is_empty() && offset != 0 {
        return Err(if credit.is_none() {
            changed_songs()
        } else {
            changed()
        });
    }
    Ok((songs, total))
}

fn changed_songs() -> Error {
    Error::conflict("歌曲列表已变化，请刷新后重新选择")
}

pub async fn songs(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(filter): Query<Library>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let configured = store.music.is_some();
    store.work(move|db|{
        let uid = user(db,&key)?.id;
        crate::file_organizer::browse(db, uid)?;
        let (tracks,total)=filter.songs(db)?;
        let version=snapshot(&tracks)?;
        Ok(Json(json!({"configured":configured,"tracks":tracks,"total":total,"limit":LIMIT,"snapshot":version})))
    }).await
}

#[derive(Deserialize)]
pub struct SongSelection {
    #[serde(flatten)]
    filter: Library,
    snapshot: String,
}
impl SongSelection {
    pub fn ids(&self, db: &Connection) -> Result<Vec<String>> {
        let (tracks, _) = self.filter.songs(db)?;
        if tracks.is_empty() || snapshot(&tracks)? != self.snapshot {
            return Err(changed_songs());
        }
        Ok(tracks.into_iter().map(|s| s.id).collect())
    }
}

fn changed() -> Error {
    Error::conflict("艺人曲目已变化，请重新打开艺人页")
}

fn snapshot(songs: &[Song]) -> Result<String> {
    Ok(digest(&serde_json::to_vec(songs).map_err(Error::internal)?))
}

pub async fn detail(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let tx=db.transaction()?;
        let uid = user(&tx,&key)?.id;
        crate::file_organizer::browse(&tx, uid)?;
        let (songs,total)=filter.songs(&tx)?;
        let mut q=tx.prepare(&format!("{CREDITS}
            SELECT c.book,c.original,count(*),m.artist FROM credits c JOIN music_albums m ON m.book=c.book
            WHERE c.available AND c.credit=?1 COLLATE NOCASE
            GROUP BY c.book ORDER BY c.original COLLATE NOCASE,c.book"))?;
        let albums=q.query_map([&filter.name], |r|Ok(json!({
            "id":r.get::<_,String>(0)?, "title":r.get::<_,String>(1)?, "count":r.get::<_,u32>(2)?, "artist":r.get::<_,String>(3)?
        })))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let version=snapshot(&songs)?;
        Ok(Json(json!({"tracks":songs,"albums":albums,"total":total,"limit":LIMIT,"snapshot":version})))
    }).await
}

#[derive(Deserialize)]
pub struct Selection {
    #[serde(flatten)]
    filter: Filter,
    snapshot: String,
}

impl Selection {
    // Re-read membership inside the same transaction as the queue replacement.
    // A stale result must not turn into a different selection on a second device.
    pub fn ids(&self, db: &Connection) -> Result<Vec<String>> {
        let (songs, _) = self.filter.songs(db)?;
        if songs.is_empty() || snapshot(&songs)? != self.snapshot {
            return Err(changed());
        }
        Ok(songs.into_iter().map(|s| s.id).collect())
    }
}
