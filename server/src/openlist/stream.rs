use super::*;
use crate::video_stream::{Slice, range};
use axum::{
    body::Body,
    http::{Method, header},
    response::Response,
};
use reqwest::Url;
use std::time::Duration;

pub(super) fn file(db: &Connection, library: &str, id: &str) -> Result<File> {
    db.query_row(
        "SELECT id,path,name,mime,size,modified FROM nas_files WHERE library=? AND id=? AND available=1",
        params![library,id],
        |row| Ok(File {
            id:row.get(0)?, path:row.get(1)?, name:row.get(2)?, mime:row.get(3)?,
            size:row.get(4)?, modified:row.get(5)?,
        }),
    ).optional()?.ok_or_else(missing)
}
pub(super) async fn issue(
    State(s): State<Store>,
    h: HeaderMap,
    Path((id, fid)): Path<(String, String)>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let uid = access(&tx, &key, &id)?;
        let f = file(&tx, &id, &fid)?;
        let c = config(&tx, &id)?;
        let (position, revision) = tx
            .query_row(
                "SELECT position_ms,revision FROM nas_progress WHERE file=? AND user_id=?",
                params![fid, uid],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?
            .unwrap_or_default();
        let tracks = sidecars::tracks(&tx,&fid)?;
        let embedded = embedded::supported(&f.mime) && crate::media_settings::enabled(&tx)?;
        let work = works::playback(&tx, &fid)?;
        let finished: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM nas_play_events WHERE file=? AND user_id=? AND revision=? AND finished)",params![fid,uid,revision],|r|r.get(0))?;
        let ticket = auth::token();
        tx.execute("DELETE FROM nas_tickets WHERE expires<=unixepoch()", [])?;
        tx.execute(
            "INSERT INTO nas_tickets VALUES(?,?,?,?,unixepoch()+43200)",
            params![auth::digest(ticket.as_bytes()), key, fid, c.revision],
        )?;
        tx.commit()?;
        Ok(Json(
            json!({"url":format!("/api/v1/nas/play/{ticket}"), "mime":f.mime,
            "positionMs":position, "revision":revision, "finished":finished, "work":work,"sidecars":tracks,"canReadEmbedded":embedded}),
        ))
    })
    .await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Position {
    position_ms: i64,
    revision: i64,
    #[serde(default)]
    finished: bool,
}
pub(super) async fn save(
    State(s): State<Store>,
    h: HeaderMap,
    Path((id, fid)): Path<(String, String)>,
    Json(p): Json<Position>,
) -> Result<Json<Value>> {
    if !(0..=3_153_600_000_000).contains(&p.position_ms) || p.revision < 0 {
        return Err(Error::bad("无效的播放位置"));
    }
    let key = session(&h)?;
    s.work(move |db| {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let uid = access(&tx, &key, &id)?;
        file(&tx, &id, &fid)?;
        let rev = tx
            .query_row(
                "SELECT revision FROM nas_progress WHERE file=? AND user_id=?",
                params![fid, uid],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            .unwrap_or(0);
        if rev != p.revision {
            return Err(Error::conflict(
                "另一客户端已保存新位置，请重新打开文件后继续。",
            ));
        }
        write_position(&tx, uid, &fid, p.position_ms, rev, p.finished)?;
        tx.commit()?;
        Ok(Json(json!({"revision":rev+1})))
    })
    .await
}
pub(super) fn write_position(
    db: &Connection,
    uid: i64,
    fid: &str,
    position_ms: i64,
    rev: i64,
    finished: bool,
) -> Result<()> {
    db.execute(
        "INSERT INTO nas_progress VALUES(?,?,?,?) ON CONFLICT(file,user_id)
            DO UPDATE SET position_ms=excluded.position_ms,revision=excluded.revision",
        params![fid, uid, position_ms, rev + 1],
    )?;
    if finished {
        db.execute(
            "UPDATE nas_play_events SET finished=1 WHERE file=? AND user_id=? AND revision=?",
            params![fid, uid, rev + 1],
        )?;
    }
    Ok(())
}
#[derive(Clone)]
pub(super) enum Access {
    Ticket(String),
    Audio(String, String),
    Download {
        session: String,
        library: String,
        file: String,
    },
}
async fn grant(s: &Store, permission: Access) -> Result<(Config, File)> {
    s.work(move |db| {
        let tx = db.transaction()?;
        authorized_file(&tx, permission)
    })
    .await
}

pub(super) fn authorized_file(db: &Connection, permission: Access) -> Result<(Config, File)> {
    let digest = match permission {
        Access::Audio(digest, fid) => {
            return listen::stream_grant(db, &digest, &fid);
        }
        Access::Download {
            session,
            library,
            file: fid,
        } => {
            access(db, &session, &library)?;
            return Ok((config(db, &library)?, file(db, &library, &fid)?));
        }
        Access::Ticket(digest) => digest,
    };
    let (key, id, fid, rev) = db
        .query_row(
            "SELECT t.session,f.library,t.file,t.revision FROM nas_tickets t JOIN nas_files f
             ON t.file=f.id WHERE t.digest=? AND t.expires>unixepoch()",
            [digest],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(missing)?;
    access(db, &key, &id)?;
    let c = config(db, &id)?;
    if c.revision != rev {
        return Err(changed());
    }
    Ok((c, file(db, &id, &fid)?))
}
fn allowed(c: &Config, url: &Url) -> Result<()> {
    http_url(url.as_str())?;
    let origin = url.origin().ascii_serialization();
    if url.fragment().is_some()
        || (url.origin() != http_url(&c.base)?.origin() && !c.origins.contains(&origin))
    {
        return Err(Error(
            StatusCode::BAD_GATEWAY,
            "下载站点未在此家庭目录的允许列表中".into(),
        ));
    }
    Ok(())
}
pub(super) async fn play(
    State(s): State<Store>,
    Path(ticket): Path<String>,
    method: Method,
    h: HeaderMap,
) -> Result<Response> {
    if ticket.len() != 64 {
        return Err(missing());
    }
    serve(
        s,
        Access::Ticket(auth::digest(ticket.as_bytes())),
        method,
        h,
    )
    .await
}
pub(super) async fn serve(
    s: Store,
    permission: Access,
    method: Method,
    h: HeaderMap,
) -> Result<Response> {
    let (c, f) = grant(&s, permission.clone()).await?;
    let permit = s
        .nas
        .transfers
        .clone()
        .try_acquire_owned()
        .map_err(|_| busy())?;
    let url = resolved_url(&s.nas, &c, &f).await?;
    let response = Response::builder()
        .header("cache-control", "private, no-store")
        .header("referrer-policy", "no-referrer")
        .header("x-content-type-options", "nosniff");
    let offline = matches!(permission, Access::Download { .. });
    if c.direct && !offline {
        grant(&s, permission).await?;
        return response
            .status(StatusCode::TEMPORARY_REDIRECT)
            .header(header::LOCATION, url.as_str())
            .body(Body::empty())
            .map_err(Error::internal);
    }
    let size = f.size as u64;
    let slice = h
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map_or(Slice::Full, |v| range(v, size));
    let mut response = response
        .header(header::CONTENT_TYPE, f.mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header("content-security-policy", "default-src 'none'; sandbox");
    let (length, wanted) = match slice {
        Slice::Unsatisfiable => {
            return response
                .status(416)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .body(Body::empty())
                .map_err(Error::internal);
        }
        Slice::Full => (size, None),
        Slice::Partial(a, b) => {
            response = response
                .status(206)
                .header(header::CONTENT_RANGE, format!("bytes {a}-{b}/{size}"));
            (b - a + 1, Some((a, b)))
        }
    };
    response = response.header(header::CONTENT_LENGTH, length);
    let res = download(&s.nas, &c, url, wanted).await?;
    check_response(&res, wanted, size, length)?;
    let (current, _) = grant(&s, permission).await?;
    if current.revision != c.revision {
        return Err(changed());
    }
    if offline {
        // Some drivers omit validators. OpenList's indexed identity also includes path, size and modification time.
        let upstream = res
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .filter(|v| v.starts_with('"'))
            .unwrap_or("");
        let etag = format!(
            "\"{}\"",
            auth::digest(format!("{}:{upstream}", f.id).as_bytes())
        );
        if h.get(header::IF_MATCH)
            .is_some_and(|v| v.as_bytes() != etag.as_bytes())
        {
            return Err(Error(
                StatusCode::PRECONDITION_FAILED,
                "原件版本已变化，请重新选择下载。".into(),
            ));
        }
        response = response.header(header::ETAG, etag);
    }
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        let data = futures_util::stream::try_unfold(
            (res, length, permit),
            |(mut upstream, left, permit)| async move {
                if left == 0 {
                    return Ok(None);
                }
                let chunk = tokio::time::timeout(Duration::from_secs(15), upstream.chunk())
                    .await
                    .ok()
                    .and_then(|v| v.ok())
                    .flatten()
                    .filter(|v| v.len() as u64 <= left)
                    .ok_or_else(|| std::io::Error::other("远端文件传输中断"))?;
                let remaining = left - chunk.len() as u64;
                Ok::<_, std::io::Error>(Some((chunk, (upstream, remaining, permit))))
            },
        );
        Body::from_stream(data)
    };
    response.body(body).map_err(Error::internal)
}

pub(super) async fn resolved_url(network: &Network, c: &Config, f: &File) -> Result<Url> {
    let resolved = network.resolve(c, &f.path).await?;
    if resolved.file.is_dir
        || resolved.file.name != f.name
        || resolved.file.modified != f.modified
        || resolved.file.size != f.size
    {
        return Err(changed());
    }
    let url = http_url(&resolved.raw_url).map_err(|_| remote::unavailable())?;
    allowed(c, &url)?;
    Ok(url)
}

pub(super) async fn download(
    network: &Network,
    c: &Config,
    mut url: Url,
    wanted: Option<(u64, u64)>,
) -> Result<reqwest::Response> {
    // The Local driver and many object stores issue URLs specifically for GET.
    for _ in 0..5 {
        let mut req = network
            .client
            .get(url.clone())
            .header(header::ACCEPT_ENCODING, "identity");
        if let Some((a, b)) = wanted {
            req = req.header(header::RANGE, format!("bytes={a}-{b}"))
        }
        let res = tokio::time::timeout(Duration::from_secs(15), req.send())
            .await
            .map_err(|_| remote::unavailable())?
            .map_err(|_| remote::unavailable())?;
        if res.status().is_redirection() {
            let value = res
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(remote::unavailable)?;
            url = url.join(value).map_err(|_| remote::unavailable())?;
            allowed(c, &url)?;
            continue;
        }
        return Ok(res);
    }
    Err(remote::unavailable())
}

pub(super) fn check_response(
    res: &reqwest::Response,
    wanted: Option<(u64, u64)>,
    size: u64,
    length: u64,
) -> Result<()> {
    let correct = if let Some((a, b)) = wanted {
        res.status() == 206
            && res
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                == Some(&format!("bytes {a}-{b}/{size}"))
    } else {
        res.status() == 200
    };
    if !correct
        || res.content_length().is_some_and(|n| n != length)
        || res
            .headers()
            .get(header::CONTENT_ENCODING)
            .is_some_and(|v| v != "identity")
    {
        return Err(remote::unavailable());
    }
    Ok(())
}
