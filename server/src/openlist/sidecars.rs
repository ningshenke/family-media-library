use super::*;
use std::{collections::HashMap, time::Duration};

pub(super) fn format(name: &str) -> Option<&'static str> {
    match name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "srt" => Some("SRT"),
        "vtt" => Some("WebVTT"),
        "ass" | "ssa" => Some("ASS"),
        "lrc" => Some("LRC"),
        "nfo" => Some("NFO"),
        _ => None,
    }
}

// A suffix such as ".zh-Hans.forced" belongs to the longest matching media stem
// in this directory. Case-sensitive storage can contain two distinct originals.
pub(super) fn index(db: &Connection, library: &str, media: &[File], assets: &[File]) -> Result<()> {
    let mut stems = HashMap::<(&str, String, bool), Vec<&File>>::new();
    for f in media {
        let (dir, name) = f.path.rsplit_once('/').unwrap();
        let stem = name.rsplit_once('.').unwrap().0;
        stems
            .entry((dir, stem.to_lowercase(), f.mime.starts_with("audio/")))
            .or_default()
            .push(f);
    }
    db.execute("DELETE FROM nas_sidecar_links WHERE sidecar IN (SELECT id FROM nas_sidecar_files WHERE library=?)", [library])?;
    let mut insert = db.prepare("INSERT INTO nas_sidecar_files(id,library,path,name,format,size,modified) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING")?;
    let mut link = db.prepare("INSERT INTO nas_sidecar_links(file,sidecar) VALUES(?,?)")?;
    let mut associations = 0;
    for a in assets {
        let (dir, name) = a.path.rsplit_once('/').unwrap();
        let mut stem = name.rsplit_once('.').unwrap().0;
        let audio = a.mime == "LRC";
        loop {
            if let Some(found) = stems.get(&(dir, stem.to_lowercase(), audio)) {
                let exact = |f: &File| f.name.rsplit_once('.').is_some_and(|(s, _)| s == stem);
                let has_exact = found.iter().any(|f| exact(f));
                // An unqualified case-insensitive fallback must resolve to a single spelling.
                if !has_exact
                    && found.iter().any(|f| {
                        f.name.rsplit_once('.').unwrap().0
                            != found[0].name.rsplit_once('.').unwrap().0
                    })
                {
                    break;
                }
                insert.execute(params![
                    a.id, library, a.path, a.name, a.mime, a.size, a.modified
                ])?;
                for f in found.iter().filter(|f| !has_exact || exact(f)) {
                    associations += 1;
                    if associations > 200_000 {
                        return Err(Error::bad("旁车文件关联过多，请缩小扫描目录"));
                    }
                    link.execute(params![f.id, a.id])?;
                }
                break;
            }
            // Language and edition suffixes apply only to lyrics and subtitles.
            if a.mime == "NFO" {
                break;
            }
            let Some((shorter, _)) = stem.rsplit_once('.') else {
                break;
            };
            stem = shorter;
        }
    }
    Ok(())
}

pub(super) fn tracks(db: &Connection, fid: &str) -> Result<Vec<Value>> {
    let mut q = db.prepare("SELECT a.id,a.name,a.format FROM nas_sidecar_links j JOIN nas_sidecar_files a ON a.id=j.sidecar WHERE j.file=? ORDER BY CASE lower(a.name) WHEN 'tvshow.nfo' THEN 2 WHEN 'season.nfo' THEN 1 ELSE 0 END,a.name COLLATE NOCASE,a.name")?;
    Ok(q.query_map([fid], |r| Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"format":r.get::<_,String>(2)?})))?.collect::<rusqlite::Result<_>>()?)
}

fn lookup(db: &Connection, key: &str, ids: &(String, String, String)) -> Result<(Config, File)> {
    let (lib, fid, sid) = ids;
    access(db, key, lib)?;
    Ok((config(db, lib)?, linked_asset(db, lib, fid, sid)?))
}

pub(super) fn linked_asset(db: &Connection, lib: &str, fid: &str, sid: &str) -> Result<File> {
    db.query_row(
        "SELECT a.id,a.path,a.name,a.format,a.size,a.modified FROM nas_sidecar_links j
        JOIN nas_sidecar_files a ON a.id=j.sidecar JOIN nas_files f ON f.id=j.file
        WHERE f.library=?1 AND a.library=?1 AND f.available AND f.id=?2 AND a.id=?3",
        params![lib, fid, sid],
        |r| {
            Ok(File {
                id: r.get(0)?,
                path: r.get(1)?,
                name: r.get(2)?,
                mime: r.get(3)?,
                size: r.get(4)?,
                modified: r.get(5)?,
            })
        },
    )
    .optional()?
    .ok_or_else(missing)
}

pub(super) async fn read(
    State(s): State<Store>,
    h: HeaderMap,
    Path(ids): Path<(String, String, String)>,
) -> Result<Json<Value>> {
    read_as(&s, session(&h)?, ids).await
}
pub(super) async fn read_as(
    s: &Store,
    key: String,
    ids: (String, String, String),
) -> Result<Json<Value>> {
    let (c, a, info) = s
        .work({
            let key = key.clone();
            let ids = ids.clone();
            move |db| {
                let tx = db.transaction()?;
                let (c, a) = lookup(&tx, &key, &ids)?;
                let info: Option<String> = tx.query_row(
                    "SELECT info FROM nas_sidecar_files WHERE id=?",
                    [&a.id],
                    |r| r.get(0),
                )?;
                Ok((c, a, info))
            }
        })
        .await?;
    if let Some(info) = info {
        return Ok(Json(serde_json::from_str(&info).map_err(Error::internal)?));
    }
    let body = fetch(s, &c, &a).await?;
    s.work(move |db| {
        let tx = db.transaction()?;
        let (current, _) = lookup(&tx, &key, &ids)?;
        if current.revision != c.revision {
            return Err(changed());
        }
        if a.mime == "NFO" {
            tx.execute(
                "UPDATE nas_sidecar_files SET info=? WHERE id=?",
                params![body.to_string(), a.id],
            )?;
        }
        tx.commit()?;
        Ok(Json(body))
    })
    .await
}

pub(super) async fn fetch(s: &Store, c: &Config, a: &File) -> Result<Value> {
    let max = match a.mime.as_str() {
        "LRC" => crate::audio_guide::MAX_TEXT,
        "NFO" => crate::video_recognition::LIMIT as usize,
        _ => crate::subtitle_text::MAX_BYTES,
    };
    if a.size < 1 || a.size as u64 > max as u64 {
        return Err(Error::bad("旁车文件超过此格式的大小限制"));
    }
    let _permit = s.nas.transfers.try_acquire().map_err(|_| busy())?;
    let bytes = tokio::time::timeout(Duration::from_secs(25), async {
        let url = stream::resolved_url(&s.nas, c, a).await?;
        let mut reply = stream::download(&s.nas, c, url, None).await?;
        stream::check_response(&reply, None, a.size as u64, a.size as u64)?;
        let mut data = Vec::with_capacity(a.size as usize);
        while let Some(chunk) = reply.chunk().await.map_err(|_| remote::unavailable())? {
            if chunk.len() > a.size as usize - data.len() {
                return Err(remote::unavailable());
            }
            data.extend_from_slice(&chunk);
        }
        if data.len() != a.size as usize {
            return Err(remote::unavailable());
        }
        Ok(data)
    })
    .await
    .map_err(|_| remote::unavailable())??;
    let body = match a.mime.as_str() {
        "LRC" => crate::audio_guide::lyric_document(&bytes)?,
        "NFO" => {
            json!({"info":crate::video_recognition::parse_nfo(std::str::from_utf8(&bytes).map_err(|_|Error::bad("NFO 需要 UTF-8 编码"))?)?})
        }
        "ASS" => json!({"ass":crate::subtitle_text::normalize(&bytes, "ASS")?}),
        _ => json!({"vtt":crate::subtitle_text::normalize(&bytes,&a.mime)?}),
    };
    Ok(body)
}
