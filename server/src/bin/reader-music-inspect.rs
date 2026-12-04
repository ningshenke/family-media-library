//! Read one inherited, seekable audio file. Output is a small JSON metadata record.
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::{
    error::Error,
    fs::File,
    io::{self, ErrorKind},
};
use symphonia::core::{
    codecs::CODEC_TYPE_NULL,
    errors::Error as MediaError,
    io::MediaSourceStream,
    meta::{Limit, MetadataOptions, MetadataRevision, StandardTagKey as Key},
    probe::Hint,
};

fn tags(out: &mut Map<String, Value>, record: &MetadataRevision) {
    for tag in record.tags() {
        let field = match tag.std_key {
            Some(Key::Album) => "album",
            Some(Key::AlbumArtist) => "albumArtist",
            Some(Key::Artist) => "artist",
            Some(Key::TrackTitle) => "title",
            Some(Key::TrackNumber) => "track",
            Some(Key::DiscNumber) => "disc",
            Some(Key::MusicBrainzAlbumId) => "release",
            _ => continue,
        };
        let value = tag.value.to_string();
        let value = value.trim();
        if value.is_empty() {
            continue;
        }
        if matches!(field, "track" | "disc") {
            if let Some(index) = value
                .split('/')
                .next()
                .and_then(|s| s.trim().parse::<u32>().ok())
            {
                out.insert(field.into(), json!(index));
            }
        } else {
            let text: String = value
                .chars()
                .filter(|c| !c.is_control())
                .take(500)
                .collect();
            if !text.is_empty() {
                out.insert(field.into(), json!(text));
            }
        }
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    #[cfg(target_os = "linux")]
    for (resource, limit) in [
        (libc::RLIMIT_AS, 384 * 1024 * 1024),
        (libc::RLIMIT_CPU, 90),
        (libc::RLIMIT_CORE, 0),
        (libc::RLIMIT_FSIZE, 65536),
    ] {
        let mut value = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        if unsafe { libc::getrlimit(resource, &mut value) } != 0 {
            return Err(io::Error::last_os_error().into());
        }
        value.rlim_cur = value.rlim_cur.min(limit);
        value.rlim_max = value.rlim_max.min(limit);
        // Each call limits only this single-file parser process.
        if unsafe { libc::setrlimit(resource, &value) } != 0 {
            return Err(io::Error::last_os_error().into());
        }
    }
    #[cfg(unix)]
    let input = {
        use std::os::fd::AsFd;
        File::from(io::stdin().as_fd().try_clone_to_owned()?)
    };
    #[cfg(windows)]
    let input = {
        use std::os::windows::io::AsHandle;
        File::from(io::stdin().as_handle().try_clone_to_owned()?)
    };
    let source = MediaSourceStream::new(Box::new(input), Default::default());
    let settings = MetadataOptions {
        limit_metadata_bytes: Limit::Maximum(1024 * 1024),
        limit_visual_bytes: Limit::Maximum(0),
    };
    let mut probed = symphonia::default::get_probe().format(
        &Hint::new(),
        source,
        &Default::default(),
        &settings,
    )?;
    let mut out = Map::new();
    if let Some(meta) = probed.metadata.get()
        && let Some(latest) = meta.current()
    {
        tags(&mut out, latest);
    }
    let mut format = probed.format;
    if let Some(latest) = format.metadata().current() {
        tags(&mut out, latest);
    }
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or("缺少音轨")?;
    let id = track.id;
    let mut hash = Sha256::new();
    let params = &track.codec_params;
    hash.update(format!("reader-music-v1/{}/", params.codec));
    hash.update(params.sample_rate.unwrap_or(0).to_le_bytes());
    hash.update(params.channels.map_or(0, |c| c.bits()).to_le_bytes());
    hash.update(params.bits_per_sample.unwrap_or(0).to_le_bytes());
    let mut packets = 0u64;
    loop {
        match format.next_packet() {
            Ok(p) if p.track_id() == id => {
                hash.update((p.data.len() as u64).to_le_bytes());
                hash.update(&p.data);
                packets += 1;
            }
            Ok(_) => (),
            Err(MediaError::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(e.into()),
        }
    }
    if packets == 0 {
        return Err("未读到音频帧".into());
    }
    out.insert("fingerprint".into(), json!(hex::encode(hash.finalize())));
    serde_json::to_writer(io::stdout().lock(), &out)?;
    Ok(())
}
