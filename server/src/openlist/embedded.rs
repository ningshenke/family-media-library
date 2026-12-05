use super::*;
use crate::{matroska_tracks, video_remux::Profile};

pub(super) fn supported(film: &File) -> bool {
    matches!(film.mime.as_str(), "video/x-matroska" | "video/webm") && matroska_tracks::supported()
}

// Keep the 64-hex download identity understood by installed Android clients.
// The slot selects a candidate; the digest binds that slot and rendition to this original.
fn track_id(film: &str, slot: u8, profile: Profile) -> String {
    let hash = auth::digest(format!("nas-embedded-v1:{film}:{}", profile.name()).as_bytes());
    format!("{slot:02x}{}", &hash[2..])
}

pub(super) fn profile(film: &File, id: &str) -> Option<Profile> {
    if id.len() != 64 || !supported(film) {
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
    let tracks = if let Some(tracks) = s.matroska_tracks.cached_tracks(&key)? {
        tracks
    } else {
        let (source, _reservation) = styled::stage(&s, &config, &film).await?;
        s.matroska_tracks.tracks(&key, &source).await?
    };
    let _permit = s.nas.transfers.try_acquire().map_err(|_| busy())?;
    stream::resolved_url(&s.nas, &config, &film).await?;
    if authorized(&s, access).await?.0.revision != config.revision {
        return Err(changed());
    }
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

async fn authorized(s: &Store, access: stream::Access) -> Result<(Config, File)> {
    s.work(move |db| {
        let tx = db.transaction()?;
        let (config, film) = stream::authorized_file(&tx, access)?;
        crate::media_settings::require_subtitles(&tx)?;
        if !supported(&film) {
            return Err(missing());
        }
        Ok((config, film))
    })
    .await
}
