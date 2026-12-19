use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    video_scan::{Scanned, modified_ns},
};
use axum::{
    Json,
    extract::{Path as Route, Query, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Tags {
    pub fingerprint: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub disc: u32,
    pub track: u32,
    release: String,
}

impl Tags {
    pub fn album_title<'a>(&'a self, relative: &'a str) -> &'a str {
        if !self.album.is_empty() {
            return &self.album;
        }
        Path::new(relative)
            .parent()
            .and_then(Path::file_name)
            .and_then(|n| n.to_str())
            .unwrap_or("未标记专辑")
    }
    pub fn group(&self, relative: &str) -> String {
        let folder = Path::new(relative).parent().unwrap_or(Path::new(""));
        if !self.release.is_empty() {
            json!(["release", self.release]).to_string()
        } else if !self.album.is_empty() && !self.album_artist.is_empty() {
            json!(["album", self.album, self.album_artist]).to_string()
        } else {
            let name = folder
                .file_name()
                .and_then(|p| p.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let numbered_disc = ["disc", "disk", "cd", "碟"].iter().any(|prefix| {
                name.strip_prefix(prefix)
                    .and_then(|n| n.trim().parse::<u32>().ok())
                    .is_some_and(|n| n > 0)
            });
            let base = if !self.album.is_empty() && numbered_disc {
                folder.parent().unwrap_or(folder)
            } else {
                folder
            };
            json!(["folder", base, self.album]).to_string()
        }
    }
}

// Give the child only inherited handles. A thumbnail probe is independent of
// scanning and its deadline must not stall playback or a search result.
pub(crate) fn inspect(input: &File, cover: bool) -> Result<File> {
    let mut output = tempfile::tempfile()?;
    let helper = std::env::current_exe()?.with_file_name(format!(
        "reader-music-inspect{}",
        std::env::consts::EXE_SUFFIX
    ));
    let mut command = Command::new(helper);
    if cover {
        command.arg("--cover");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut process = command
        .env_clear()
        .stdin(input.try_clone()?)
        .stdout(output.try_clone()?)
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| Error::internal(format!("无法启动音乐解析器：{e}")))?;
    let deadline = Instant::now() + Duration::from_secs(if cover { 4 } else { 120 });
    loop {
        if let Some(status) = process.try_wait()? {
            if !status.success() {
                return Err(Error::bad("无法解析歌曲的音频帧或标签"));
            }
            break;
        }
        if Instant::now() >= deadline {
            let _ = process.kill();
            let _ = process.wait();
            return Err(Error::bad("单曲解析超时"));
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    output.seek(SeekFrom::Start(0))?;
    Ok(output)
}

pub fn read_tags(db: &Connection, root: &Path, file: &Scanned) -> Result<Tags> {
    let old:Option<String>=db.query_row("SELECT t.tags FROM music_tags t JOIN audio_chapters c ON c.id=t.chapter WHERE c.is_music=1 AND c.digest=? LIMIT 1",
        [&file.id],|r|r.get(0)).optional()?;
    if let Some(raw) = old {
        return serde_json::from_str(&raw).map_err(Error::internal);
    }
    let real = root.join(&file.path).canonicalize()?;
    if !real.starts_with(root) {
        return Err(Error::bad("歌曲超出音乐目录"));
    }
    let input = File::open(real)?;
    let unchanged = || -> Result<()> {
        let meta = input.metadata()?;
        if !meta.is_file() || meta.len() != file.size as u64 || modified_ns(&meta)? != file.stamp {
            return Err(Error::conflict("歌曲在扫描时发生变化，请重新扫描"));
        }
        Ok(())
    };
    unchanged()?;
    let output = inspect(&input, false)?;
    unchanged()?;
    let tags: Tags = serde_json::from_reader(output.take(65536)).map_err(Error::internal)?;
    if tags.fingerprint.len() != 64 {
        return Err(Error::bad("歌曲缺少有效音频标识"));
    }
    Ok(tags)
}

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
    if search.q.len() > 500 {
        return Err(Error::bad("搜索词过长"));
    }
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            crate::file_organizer::browse(db, uid)?;
            album_page(db, uid, search, configured)
        })
        .await
}

fn album_page(db: &Connection, uid: i64, search: Search, configured: bool) -> Result<Json<Value>> {
    let term = search.q.trim();
    let mut query=db.prepare("SELECT b.id,b.title,m.artist,(SELECT count(*) FROM audio_chapters c WHERE c.book=b.id AND c.available) AS tracks,
        last.title,p.position_ms,p.duration_ms,last.id,last.available,
        CASE WHEN p.position_ms=p.duration_ms AND last.available THEN
          (SELECT n.title FROM audio_display n WHERE n.book=b.id AND n.available=1
           AND (n.ordinal,n.id)>(last.ordinal,last.id) ORDER BY n.ordinal,n.id LIMIT 1)
        END FROM music_albums m JOIN audio_books b ON b.id=m.book
        LEFT JOIN audio_progress p ON p.book=b.id AND p.user_id=?1 LEFT JOIN audio_display last ON last.id=p.chapter
        WHERE (tracks>0 OR (p.user_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM archived_media a WHERE a.kind='music' AND a.item=p.chapter))) AND (?2='' OR instr(lower(b.title||' '||m.artist),lower(?2))>0 OR
          EXISTS(SELECT 1 FROM audio_display c WHERE c.book=b.id AND c.available AND
            instr(lower(c.title||' '||c.artist||' '||c.album||' '||c.date),lower(?2))>0))
        ORDER BY b.title COLLATE NOCASE,m.artist COLLATE NOCASE,b.id LIMIT 49 OFFSET ?3")?;
    let mut rows = query.query(params![uid, term, search.offset])?;
    let mut albums = Vec::new();
    let mut next = None;
    while let Some(row) = rows.next()? {
        if albums.len() == 48 {
            next = search.offset.checked_add(48);
            break;
        }
        let id: String = row.get(0)?;
        let matches = if term.is_empty() {
            Vec::new()
        } else {
            tracks(db, &id, term, 3)?
        };
        let position = row.get::<_, Option<i64>>(5)?;
        let duration = row.get::<_, Option<i64>>(6)?;
        let available = row.get::<_, Option<bool>>(8)?.unwrap_or(false);
        let next = row.get::<_, Option<String>>(9)?;
        let ended = available && duration.unwrap_or(0) > 0 && position == duration;
        albums.push(
            json!({"id":id,"title":row.get::<_,String>(1)?,"artist":row.get::<_,String>(2)?,
            "tracks":row.get::<_,u32>(3)?,"lastTrack":row.get::<_,Option<String>>(4)?,
            "positionMs":position,"durationMs":duration,"lastId":row.get::<_,Option<String>>(7)?,
            "missing":position.is_some() && !available,"finished":ended && next.is_none(),
            "playNext":if ended {next} else {None},"matches":matches}),
        );
    }
    Ok(Json(
        json!({"configured":configured,"albums":albums,"next":next}),
    ))
}

fn tracks(db: &Connection, id: &str, term: &str, limit: i64) -> Result<Vec<Value>> {
    let mut q=db.prepare(&format!("{} SELECT c.id,c.title,c.credit,c.disc,c.track,c.album,c.date
        FROM credits c WHERE c.available AND c.book=?1 AND
        (?2='' OR instr(lower(c.title||' '||c.credit||' '||c.album||' '||c.date),lower(?2))>0) ORDER BY c.ordinal,c.id LIMIT ?3",crate::music_artists::CREDITS))?;
    let rows = q.query_map(params![id, term, limit], |r| {
        Ok(
            json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,
        "artist":r.get::<_,String>(2)?,"disc":r.get::<_,u32>(3)?,"track":r.get::<_,u32>(4)?,"releaseTitle":r.get::<_,String>(5)?,"releaseDate":r.get::<_,String>(6)?}),
        )
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}
pub async fn album(
    State(store): State<Store>,
    headers: HeaderMap,
    Route(id): Route<String>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let uid = user(db, &key)?.id;
            crate::file_organizer::browse(db, uid)?;
            let exists: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM music_albums WHERE book=?)",
                [&id],
                |r| r.get::<_, bool>(0),
            )?;
            if !exists {
                return Err(Error(StatusCode::NOT_FOUND, "专辑不存在".into()));
            }
            Ok(Json(json!({"tracks":tracks(db,&id,"",-1)?,
                "listen":crate::audiobooks::listening_summary(db,uid,&id)?})))
        })
        .await
}
