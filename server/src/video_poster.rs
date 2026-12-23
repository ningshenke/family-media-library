//! Extract only from authenticated, unchanged local videos. The native worker
//! gets an inherited file handle and a small fixed-format output pipe.
use crate::{
    auth::{session, user},
    covers,
    db::{Error, Result, Store, desktop_volume},
    media_art::{Artwork, Still, checked_path, poster},
    video_remux::demuxer,
    video_scan::modified_ns,
    video_worker::Worker,
};
use axum::{
    body::{Body, to_bytes},
    extract::{Path, Query, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use std::{collections::VecDeque, fs::File, path::PathBuf, process::Stdio, time::Duration};
use tokio::io::AsyncReadExt;

#[derive(Clone)]
struct Frame {
    image: Still,
    blank: bool,
}

#[derive(Default)]
pub(crate) struct Frames(VecDeque<(String, Option<Frame>)>);

struct Movie {
    work: String,
    mime: String,
    revision: i64,
    paths: Vec<(String, i64, i64)>,
}

fn movie(db: &Connection, id: &str) -> Result<Movie> {
    let (work,mime,revision)=db.query_row(
        "WITH target AS (
            SELECT CASE WHEN group_id IS NOT NULL THEN 'film/'||group_id
                        WHEN series_key IS NOT NULL THEN 'series/'||series_key
                        ELSE 'file/'||id END AS work, mime
            FROM video_editions WHERE id=?1 AND NOT EXISTS(
              SELECT 1 FROM archived_media WHERE kind='videos' AND item=?1))
         SELECT work,target.mime,coalesce(p.revision,0) FROM target LEFT JOIN video_posters p USING(work)",
        [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))
    ).optional()?.ok_or_else(||Error(StatusCode::NOT_FOUND,"未找到影片".into()))?;
    let mut query = db.prepare(
        "SELECT f.path,v.size,f.mtime_ns FROM video_files f JOIN videos v ON v.id=f.video
        WHERE f.video=? ORDER BY f.path LIMIT 4",
    )?;
    let paths = query
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Movie {
        work,
        mime,
        revision,
        paths,
    })
}

struct Source {
    path: PathBuf,
    file: File,
    size: u64,
    stamp: i64,
}

impl Source {
    fn current(&self) -> bool {
        let valid = |m: std::fs::Metadata| {
            m.is_file() && m.len() == self.size && modified_ns(&m).ok() == Some(self.stamp)
        };
        self.file.metadata().is_ok_and(valid)
            && self.path.symlink_metadata().is_ok_and(valid)
            && self.path.canonicalize().is_ok_and(|v| v == self.path)
    }
}

impl Movie {
    fn sources<'a>(&'a self, root: &'a std::path::Path) -> impl Iterator<Item = Source> + 'a {
        self.paths.iter().filter_map(move |(p, size, stamp)| {
            let size = u64::try_from(*size).ok()?;
            let path = checked_path(root, p, size, *stamp)?;
            let file = File::open(&path).ok()?;
            let source = Source {
                path,
                file,
                size,
                stamp: *stamp,
            };
            source.current().then_some(source)
        })
    }
}

// Allow one decode per server. Requests waiting for the same file reuse the
// result, including unsupported codecs. Never cache access or path checks.
async fn frame(store: &Store, id: &str, src: &Source, mime: &str, percent: u8) -> Option<Frame> {
    let format = demuxer(mime)?;
    let mut cache = store.video_frames.lock().await;
    if !src.current() || desktop_volume().is_err() {
        return None;
    }
    let key = format!("{id}/{percent}");
    if let Some(index) = cache.0.iter().position(|entry| entry.0 == key) {
        let entry = cache.0.remove(index)?;
        let found = entry.1.clone();
        cache.0.push_back(entry);
        return found;
    }
    let mut child = Worker::Remux
        .command()
        .ok()?
        .args(["poster", &percent.to_string(), format])
        .stdin(Stdio::from(src.file.try_clone().ok()?))
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut bytes = Vec::new();
    let read = async {
        let mut pipe = child.stdout.take()?.take(480 * 480 * 3 + 6);
        pipe.read_to_end(&mut bytes).await.ok()?;
        child.wait().await.ok()?.success().then_some(())
    };
    let ok = tokio::time::timeout(Duration::from_secs(9), read)
        .await
        .ok()
        .flatten();
    let still = if ok.is_some() {
        tokio::task::spawn_blocking(move || encode(bytes))
            .await
            .ok()?
    } else {
        None
    };
    if !src.current() || desktop_volume().is_err() {
        return None;
    }
    cache.0.push_back((key, still.clone()));
    let mut used: usize = cache
        .0
        .iter()
        .filter_map(|(_, v)| v.as_ref().map(|f| f.image.1.len()))
        .sum();
    while used > 16 * 1024 * 1024 || cache.0.len() > 256 {
        if let Some(old) = cache.0.pop_front()?.1 {
            used -= old.image.1.len();
        }
    }
    still
}

// Discard near-black or near-white transitions for automatic posters only.
// Test the decoded pixels before JPEG compression. A dark scene with details
// should still qualify, even when it has letterboxing.
fn blank_frame(rgb: &image::RgbImage) -> bool {
    let limit = rgb.width() * rgb.height() * 98 / 100;
    let (mut black, mut white) = (0, 0);
    for &image::Rgb([r, g, b]) in rgb.pixels() {
        if r.max(g).max(b) <= 16 {
            black += 1;
        } else if r.min(g).min(b) >= 240 {
            white += 1;
        }
    }
    black > limit || white > limit
}

fn encode(mut bytes: Vec<u8>) -> Option<Frame> {
    let &[a, b, c, d, turns] = bytes.first_chunk::<5>()?;
    let w = u32::from(u16::from_le_bytes([a, b]));
    let h = u32::from(u16::from_le_bytes([c, d]));
    if !(1..=480).contains(&w) || !(1..=480).contains(&h) || bytes.len() != 5 + (w * h * 3) as usize
    {
        return None;
    }
    let rgb = image::RgbImage::from_raw(w, h, bytes.split_off(5))?;
    let rgb = match turns {
        0 => rgb,
        1 => image::imageops::rotate90(&rgb),
        2 => image::imageops::rotate180(&rgb),
        3 => image::imageops::rotate270(&rgb),
        _ => return None,
    };
    let mut encoded = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut encoded, 86)
        .encode_image(&rgb)
        .ok()?;
    Some(Frame {
        image: ("image/jpeg", encoded),
        blank: blank_frame(&rgb),
    })
}

async fn capture(
    store: &Store,
    id: &str,
    src: &Source,
    mime: &str,
    percent: Option<u8>,
) -> Option<Still> {
    if let Some(exact) = percent {
        return frame(store, id, src, mime, exact).await.map(|f| f.image);
    }
    // Seek errors often affect every nonzero offset. In that case go
    // straight to the opening, keeping the unsupported-codec cost bounded.
    for at in [20, 50, 75] {
        match frame(store, id, src, mime, at).await {
            Some(f) if !f.blank => return Some(f.image),
            Some(_) => continue,
            None => {
                return frame(store, id, src, mime, 0)
                    .await
                    .filter(|f| !f.blank)
                    .map(|f| f.image);
            }
        }
    }
    None
}

#[derive(Default, Deserialize)]
pub struct Sample {
    percent: Option<u8>,
    #[serde(default)]
    banner: bool,
}

pub async fn get(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(sample): Query<Sample>,
) -> Result<Response> {
    render(store, id, headers, sample, false).await
}

pub async fn download_art(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    render(store, id, headers, Sample::default(), true).await
}

async fn render(
    store: Store,
    id: String,
    headers: HeaderMap,
    sample: Sample,
    offline: bool,
) -> Result<Response> {
    let key = session(&headers)?;
    let root = store.videos.clone();
    let video = id.clone();
    let percent = sample.percent;
    let artwork = if sample.banner {
        Artwork::Banner
    } else {
        Artwork::Poster
    };
    let permit = store
        .cover_work
        .clone()
        .acquire_owned()
        .await
        .map_err(Error::internal)?;
    let result = store
        .work(move |db| {
            let _permit = permit;
            let tx = db.transaction()?;
            let who = user(&tx, &key)?;
            if let Some(n) = percent {
                who.require_admin()?;
                if n > 99 {
                    return Err(Error::bad("请选择 0 到 99 之间的位置"));
                }
            }
            desktop_volume()?;
            let movie = match movie(&tx, &video) {
                Ok(v) => v,
                Err(e) if e.0 == StatusCode::NOT_FOUND => return Ok(None),
                Err(e) => return Err(e),
            };
            let mut paths = movie.sources(&root);
            let Some(first) = paths.next() else {
                return Ok(None);
            };
            let mut picture = None;
            let mut kind = "frame";
            if percent.is_none() {
                let uploaded = tx
                    .query_row(
                        "SELECT mime,image FROM video_posters WHERE work=? AND image IS NOT NULL",
                        [&movie.work],
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?)),
                    )
                    .optional()?;
                if let Some((mime, data)) = uploaded {
                    kind = "custom";
                    picture = Some((
                        if mime == "image/png" {
                            "image/png"
                        } else {
                            "image/jpeg"
                        },
                        data,
                    ));
                } else {
                    for path in
                        std::iter::once(first.path.clone()).chain(paths.by_ref().map(|p| p.path))
                    {
                        if let Some(image) = poster(&root, &path, artwork) {
                            kind = "sidecar";
                            picture = Some(image);
                            break;
                        }
                    }
                }
            }
            drop(paths);
            Ok(Some((movie, first, picture, kind)))
        })
        .await?;
    let private = [(header::CACHE_CONTROL, "private, no-store")];
    let Some((movie, source, mut image, kind)) = result else {
        return Ok((StatusCode::NO_CONTENT, private).into_response());
    };
    if image.is_none() {
        image = capture(&store, &id, &source, &movie.mime, percent).await;
    }
    desktop_volume()?;
    if !source.current() {
        return Ok((StatusCode::NO_CONTENT, private).into_response());
    }
    if offline {
        let art = if let Some((_, bytes)) = image {
            let permit = store
                .cover_work
                .acquire_owned()
                .await
                .map_err(Error::internal)?;
            tokio::task::spawn_blocking(move || {
                let _permit = permit;
                crate::media_art::compact_jpeg(&bytes)
            })
            .await
            .map_err(Error::internal)?
        } else {
            None
        };
        return Ok((
            private,
            axum::Json(serde_json::json!({"video":id,"art":art})),
        )
            .into_response());
    }
    let metadata = [
        ("x-poster-work", movie.work),
        ("x-poster-revision", movie.revision.to_string()),
        (
            "x-poster-source",
            if image.is_some() { kind } else { "none" }.to_string(),
        ),
    ];
    Ok(match image {
        Some((mime, bytes)) => {
            (private, metadata, [(header::CONTENT_TYPE, mime)], bytes).into_response()
        }
        None => (StatusCode::NO_CONTENT, private, metadata).into_response(),
    })
}

#[derive(Deserialize)]
pub struct Change {
    work: String,
    revision: i64,
}

pub async fn edit(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(change): Query<Change>,
    method: Method,
    body: Body,
) -> Result<StatusCode> {
    let key = session(&headers)?;
    let auth = key.clone();
    store
        .work(move |db| user(db, &auth)?.require_admin())
        .await?;
    let (mime, image) = if method == Method::PUT {
        let permit = store
            .upload_chunks
            .clone()
            .acquire_owned()
            .await
            .map_err(Error::internal)?;
        let bytes = tokio::time::timeout(Duration::from_secs(45), to_bytes(body, 8 * 1024 * 1024))
            .await
            .map_err(|_| Error::bad("封面上传超时"))?
            .map_err(|_| Error::bad("图片读取失败或超过 8 MiB"))?;
        drop(permit);
        let permit = store
            .cover_work
            .clone()
            .acquire_owned()
            .await
            .map_err(Error::internal)?;
        let (mime, bytes) = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            covers::thumbnail(bytes.to_vec())
        })
        .await
        .map_err(Error::internal)??;
        (Some(mime), Some(bytes))
    } else {
        (None, None)
    };
    let root = store.videos.clone();
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        user(&tx,&key)?.require_admin()?;
        desktop_volume()?;
        let target=movie(&tx,&id)?;
        if target.work!=change.work || target.revision!=change.revision || target.sources(&root).next().is_none(){
            return Err(Error::conflict("影片或封面已变化，请刷新片库后重试"));
        }
        tx.execute("INSERT INTO video_posters(work,revision,mime,image) VALUES(?,1,?,?)
          ON CONFLICT(work) DO UPDATE SET revision=revision+1,mime=excluded.mime,image=excluded.image",
          params![target.work,mime,image])?;
        tx.commit()?;
        Ok(StatusCode::NO_CONTENT)
    }).await
}
