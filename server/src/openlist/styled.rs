use super::*;
use crate::{
    video_remux::Profile,
    video_stream::{Original, serve_file},
};
use axum::{
    http::{Method, header},
    response::Response,
};
use std::time::Duration;
use tokio::io::{AsyncSeekExt, AsyncWriteExt};

pub(super) fn routes() -> Router<Store> {
    Router::new()
        .route(
            "/api/v1/nas/{id}/files/{file}/sidecars/{asset}/prepare",
            post(prepare),
        )
        .route("/api/v1/nas/play/{ticket}/styled/{asset}", get(play))
        .route(
            "/api/v1/nas/{id}/files/{file}/sidecars/{asset}/download",
            get(download).post(prepare),
        )
}

struct Selection {
    config: Config,
    film: File,
    sidecar: Option<File>,
    cache_id: String,
    profile: Profile,
}

pub(super) fn cache_id(config: &Config, film: &File) -> String {
    auth::digest(
        format!(
            "nas-styled-v1:{}:{}:{}",
            config.id, config.revision, film.id
        )
        .as_bytes(),
    )
}

async fn selection(s: &Store, access: stream::Access, sid: &str) -> Result<Selection> {
    let asset = sid.to_owned();
    let (config, film, sidecar, profile) = s
        .work(move |db| {
            let tx = db.transaction()?;
            let (config, film) = stream::authorized_file(&tx, access)?;
            if let Some(profile) = embedded::profile(&film, &asset) {
                crate::media_settings::require_subtitles(&tx)?;
                return Ok((config, film, None, profile));
            }
            let subtitle = sidecars::linked_asset(&tx, &config.id, &film.id, &asset)?;
            if subtitle.mime != "ASS" {
                return Err(missing());
            }
            let profile = Profile::ass(&film.id, &subtitle.id)?;
            Ok((config, film, Some(subtitle), profile))
        })
        .await?;
    if !matches!(
        film.mime.as_str(),
        "video/mp4" | "video/quicktime" | "video/x-matroska" | "video/webm"
    ) {
        return Err(Error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "当前支持为 MP4、MOV、MKV 和 WebM 影片绘制 ASS 字幕".into(),
        ));
    }
    let cache_id = cache_id(&config, &film);
    Ok(Selection {
        config,
        film,
        sidecar,
        cache_id,
        profile,
    })
}

pub(super) async fn stage<'a>(
    s: &'a Store,
    config: &Config,
    film: &File,
) -> Result<(Original, crate::video_remux::InputReservation<'a>)> {
    let (file, reservation) = s.video_remux.stage_input(film.size as u64).await?;
    let source = tokio::time::timeout(Duration::from_secs(1800), copy_input(s, config, film, file))
        .await
        .map_err(|_| Error(StatusCode::GATEWAY_TIMEOUT, "读取家庭存储影片超时".into()))??;
    Ok((source, reservation))
}

async fn copy_input(
    s: &Store,
    config: &Config,
    film: &File,
    mut file: tokio::fs::File,
) -> Result<Original> {
    let size = film.size as u64;
    let _permit = s.nas.transfers.try_acquire().map_err(|_| busy())?;
    let url = stream::resolved_url(&s.nas, config, film).await?;
    let mut reply = stream::download(&s.nas, config, url, None).await?;
    stream::check_response(&reply, None, size, size)?;
    let mut left = size;
    loop {
        let chunk = tokio::time::timeout(Duration::from_secs(15), reply.chunk())
            .await
            .map_err(|_| remote::unavailable())?
            .map_err(|_| remote::unavailable())?;
        let Some(chunk) = chunk else { break };
        if chunk.len() as u64 > left {
            return Err(remote::unavailable());
        }
        file.write_all(&chunk).await?;
        left -= chunk.len() as u64;
    }
    if left != 0 {
        return Err(remote::unavailable());
    }
    file.flush().await?;
    file.rewind().await?;
    let mime = if film.mime == "video/quicktime" {
        "video/mp4"
    } else {
        &film.mime
    };
    Original::staged(file.into_std().await, mime.to_owned(), size)
}

async fn verify(s: &Store, pick: &Selection, access: stream::Access, sid: &str) -> Result<()> {
    let _permit = s.nas.transfers.try_acquire().map_err(|_| busy())?;
    stream::resolved_url(&s.nas, &pick.config, &pick.film).await?;
    if let Some(sidecar) = &pick.sidecar {
        stream::resolved_url(&s.nas, &pick.config, sidecar).await?;
    }
    if selection(s, access, sid).await?.cache_id != pick.cache_id {
        return Err(changed());
    }
    Ok(())
}

async fn prepare(
    State(s): State<Store>,
    h: HeaderMap,
    Path((library, file, sid)): Path<(String, String, String)>,
) -> Result<Json<Value>> {
    let access = stream::Access::Download {
        session: session(&h)?,
        library,
        file,
    };
    let pick = selection(&s, access.clone(), &sid).await?;
    let embedded_name = |tracks: Vec<crate::video_subtitle::Track>| {
        tracks.into_iter().find_map(|t| {
            let slot = crate::matroska_tracks::index(&pick.cache_id, &t.id)?;
            let p = if t.picture {
                Profile::Picture(slot)
            } else {
                Profile::Ass(slot)
            };
            (p == pick.profile).then_some(t.label)
        })
    };
    if s.video_remux
        .lookup(&pick.cache_id, None, pick.profile)
        .await?
        .is_none()
    {
        let script = match &pick.sidecar {
            Some(sidecar) => sidecars::fetch(&s, &pick.config, sidecar).await?,
            None => Value::Null,
        };
        let (source, _reservation) = stage(&s, &pick.config, &pick.film).await?;
        if pick.sidecar.is_none() {
            let tracks = s.matroska_tracks.tracks(&pick.cache_id, &source).await?;
            embedded_name(tracks).ok_or_else(missing)?;
        }
        let current = selection(&s, access.clone(), &sid).await?;
        if current.cache_id != pick.cache_id {
            return Err(changed());
        }
        s.video_remux
            .prepare(
                &pick.cache_id,
                &source,
                None,
                pick.profile,
                script["ass"].as_str(),
            )
            .await?;
    }
    // Resolve both again after a long transfer/encode, including on a warm hit.
    verify(&s, &pick, access, &sid).await?;
    let name = match (pick.sidecar, pick.profile) {
        (Some(sidecar), _) => sidecar.name,
        (None, Profile::Picture(slot) | Profile::Ass(slot)) => s
            .matroska_tracks
            .cached_tracks(&pick.cache_id)?
            .and_then(embedded_name)
            .unwrap_or_else(|| format!("片内字幕 · 轨道 {}", slot + 1)),
        _ => return Err(missing()),
    };
    Ok(Json(json!({"ready":true, "name":name})))
}

async fn play(
    State(s): State<Store>,
    Path((ticket, sid)): Path<(String, String)>,
    method: Method,
    headers: HeaderMap,
) -> Result<Response> {
    if ticket.len() != 64 || sid.len() != 64 {
        return Err(missing());
    }
    let permission = stream::Access::Ticket(auth::digest(ticket.as_bytes()));
    serve(s, permission, sid, method, headers).await
}

async fn download(
    State(s): State<Store>,
    h: HeaderMap,
    Path((library, file, sid)): Path<(String, String, String)>,
    method: Method,
) -> Result<Response> {
    let access = stream::Access::Download {
        session: session(&h)?,
        library,
        file,
    };
    serve(s, access, sid, method, h).await
}

async fn serve(
    s: Store,
    permission: stream::Access,
    sid: String,
    method: Method,
    headers: HeaderMap,
) -> Result<Response> {
    let offline = matches!(permission, stream::Access::Download { .. });
    let pick = selection(&s, permission.clone(), &sid).await?;
    let cached = s
        .video_remux
        .lookup(&pick.cache_id, None, pick.profile)
        .await?
        .ok_or_else(|| Error::conflict("带字幕的副本已腾出，请重新选择字幕"))?;
    let size = cached.file.metadata()?.len();
    let tag = if offline {
        let _permit = s.nas.transfers.try_acquire().map_err(|_| busy())?;
        cached.download_tag().await?.to_owned()
    } else {
        crate::video_remux::tag(&pick.cache_id, None, pick.profile, &cached.file)?
    };
    verify(&s, &pick, permission, &sid).await?;
    if offline
        && headers
            .get(header::IF_MATCH)
            .is_some_and(|v| v.as_bytes() != format!("\"{tag}\"").as_bytes())
    {
        return Err(Error(
            StatusCode::PRECONDITION_FAILED,
            "字幕下载版本已经变化，已有分片仍保存在设备上".into(),
        ));
    }
    let mut response = serve_file(
        cached.file,
        &tag,
        "video/mp4",
        size,
        Some(cached.lease),
        method,
        &headers,
    )
    .await?;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    response
        .headers_mut()
        .insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    Ok(response)
}
