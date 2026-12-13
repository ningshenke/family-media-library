use super::*;
use crate::{matroska_tracks, video_remux::Profile};

pub(super) fn supported(mime: &str) -> bool {
    // NAS downloads burn text into video and require the libass worker.
    crate::video_worker::STYLED
        && crate::video_remux::demuxer(mime).is_some()
        && matroska_tracks::supported()
}

// Keep the 64-hex download identity understood by installed Android clients.
// The slot selects a candidate; the digest binds that slot and rendition to this original.
fn track_id(film: &str, slot: u8, profile: Profile) -> String {
    let hash = auth::digest(format!("nas-embedded-v1:{film}:{}", profile.name()).as_bytes());
    format!("{slot:02x}{}", &hash[2..])
}

pub(super) fn profile(film: &File, id: &str) -> Option<Profile> {
    if id.len() != 64 || !supported(&film.mime) {
        return None;
    }
    let slot = u8::from_str_radix(id.get(..2)?, 16).ok()?;
    if slot >= 64 {
        return None;
    }
    [Profile::Picture(slot), Profile::Ass(slot)]
        .into_iter()
        .find(|p| track_id(&film.id, slot, *p) == id)
}

pub(super) async fn discover(
    State(s): State<Store>,
    h: HeaderMap,
    Path((library, file)): Path<(String, String)>,
) -> Result<Json<Value>> {
    let access = stream::Access::Download {
        session: session(&h)?,
        library,
        file,
    };
    let (config, film) = authorized(&s, access.clone()).await?;
    let key = styled::cache_id(&config, &film);
    let tracks = tracks(&s, &access, &config, &film, &key).await?;
    let mut assets = Vec::with_capacity(tracks.len());
    for t in tracks {
        let slot = matroska_tracks::index(&key, &t.id).ok_or_else(missing)?;
        let profile = if t.picture {
            Profile::Picture(slot)
        } else {
            Profile::Ass(slot)
        };
        assets
            .push(json!({"id":track_id(&film.id,slot,profile),"name":t.label,"format":"Embedded"}));
    }
    Ok(Json(json!({"tracks":assets})))
}

pub(super) async fn check_access(
    s: &Store,
    access: &stream::Access,
    config: &Config,
) -> Result<()> {
    if authorized(s, access.clone()).await?.0.revision != config.revision {
        return Err(changed());
    }
    Ok(())
}

async fn verify(s: &Store, access: &stream::Access, config: &Config, film: &File) -> Result<()> {
    let _permit = s.nas.transfers.try_acquire().map_err(|_| busy())?;
    stream::resolved_url(&s.nas, config, film).await?;
    check_access(s, access, config).await
}

async fn tracks(
    s: &Store,
    access: &stream::Access,
    config: &Config,
    film: &File,
    key: &str,
) -> Result<Vec<crate::video_subtitle::Track>> {
    if let Some(tracks) = s.matroska_tracks.cached_tracks(key)? {
        verify(s, access, config, film).await?;
        return Ok(tracks);
    }
    let _probe = s.nas.probes.try_acquire().map_err(|_| busy())?;
    if let Some(directory) = range_probe::read(s, config, film, access).await? {
        verify(s, access, config, film).await?;
        return s.matroska_tracks.remember_tracks(key, directory);
    }
    check_access(s, access, config).await?;
    let (source, _reservation) = styled::stage(s, config, film).await.map_err(|e| {
        if e.0 == StatusCode::INSUFFICIENT_STORAGE {
            Error(e.0,"分段读取未能取得完整轨道目录，视频缓存空间也不足以暂存原片。请检查 NAS 是否支持范围读取，或提高视频缓存配额。".into())
        } else { e }
    })?;
    verify(s, access, config, film).await?;
    let tracks = s.matroska_tracks.tracks(key, &source).await?;
    check_access(s, access, config).await?;
    Ok(tracks)
}

async fn authorized(s: &Store, access: stream::Access) -> Result<(Config, File)> {
    s.work(move |db| {
        let tx = db.transaction()?;
        let (config, film) = stream::authorized_file(&tx, access)?;
        crate::media_settings::require_subtitles(&tx)?;
        if !supported(&film.mime) {
            return Err(missing());
        }
        Ok((config, film))
    })
    .await
}
