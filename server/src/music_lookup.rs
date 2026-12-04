use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    outbound,
    track_metadata::mbid,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::VecDeque, sync::OnceLock, time::Duration};
use tokio::{sync::Mutex, time::Instant};

#[derive(Deserialize, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
pub struct Query {
    title: String,
    #[serde(default)]
    artist: String,
}

fn search_text(s: &str, required: bool) -> Result<String> {
    if s.chars().count() > 160
        || s.chars().any(char::is_control)
        || (required && s.trim().is_empty())
    {
        return Err(Error::bad("曲名必填，每项最多 160 个字"));
    }
    Ok(s.trim().to_string())
}

fn recording_id(text: &str) -> Result<Option<&str>> {
    if mbid(text) {
        return Ok(Some(text));
    }
    if let Some(path) = text.strip_prefix("https://musicbrainz.org/recording/") {
        let id = path
            .split(['#', '?'])
            .next()
            .unwrap_or_default()
            .trim_end_matches('/');
        if mbid(id) {
            return Ok(Some(id));
        }
        return Err(Error::bad("请填写有效的 MusicBrainz 录音编号"));
    }
    if text.contains("://") {
        return Err(Error::bad("仅支持 MusicBrainz 官方录音链接或公开曲名"));
    }
    Ok(None)
}

fn quoted(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

#[derive(Serialize, Clone)]
struct Release {
    id: String,
    title: String,
    date: String,
    country: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Recording {
    id: String,
    title: String,
    artist: String,
    note: String,
    length_ms: Option<u64>,
    releases: Vec<Release>,
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().to_owned()
}

fn parse(v: &Value) -> Option<Recording> {
    let id = v["id"].as_str()?.to_owned();
    let title = v["title"].as_str()?.trim().to_owned();
    if !mbid(&id) || title.is_empty() {
        return None;
    }
    let mut artist = String::new();
    for credit in v["artist-credit"].as_array().into_iter().flatten() {
        if let Some(name) = credit["name"]
            .as_str()
            .or_else(|| credit["artist"]["name"].as_str())
        {
            artist.push_str(name);
            artist.push_str(credit["joinphrase"].as_str().unwrap_or_default());
        }
    }
    let releases = v["releases"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let id = r["id"].as_str()?;
            let title = r["title"].as_str()?;
            if !mbid(id) || title.trim().is_empty() {
                return None;
            }
            Some(Release {
                id: id.to_owned(),
                title: title.to_owned(),
                date: text(r, "date"),
                country: text(r, "country"),
            })
        })
        .take(32)
        .collect();
    Some(Recording {
        id,
        title,
        artist,
        note: text(v, "disambiguation"),
        length_ms: v["length"].as_u64(),
        releases,
    })
}

struct Entry {
    query: Query,
    time: Instant,
    results: Vec<Recording>,
}
#[derive(Default)]
struct Lookup {
    http: outbound::CatalogRequests,
    cache: VecDeque<Entry>,
}
static STATE: OnceLock<Mutex<Lookup>> = OnceLock::new();

fn unavailable() -> Error {
    Error(
        StatusCode::BAD_GATEWAY,
        "MusicBrainz 暂时无法提供资料，请稍后重试或手工填写。".into(),
    )
}

impl Lookup {
    async fn search(&mut self, q: Query) -> Result<Vec<Recording>> {
        self.cache
            .retain(|e| e.time.elapsed() < Duration::from_secs(900));
        if let Some(entry) = self.cache.iter().find(|e| e.query == q) {
            return Ok(entry.results.clone());
        }
        let client = outbound::catalog_client(outbound::CATALOG_AGENT)?;
        let results = if mbid(&q.title) {
            let id = &q.title;
            let url = format!("https://musicbrainz.org/ws/2/recording/{id}");
            let request = client
                .get(url)
                .query(&[("inc", "artist-credits+releases"), ("fmt", "json")]);
            let data = self
                .http
                .json(request, 2 * 1024 * 1024, unavailable)
                .await?;
            vec![parse(&data).ok_or_else(unavailable)?]
        } else {
            let mut expression = format!("recording:{}", quoted(&q.title));
            if !q.artist.is_empty() {
                expression += &format!(" AND artist:{}", quoted(&q.artist));
            }
            let request = client
                .get("https://musicbrainz.org/ws/2/recording/")
                .query(&[
                    ("query", expression.as_str()),
                    ("limit", "8"),
                    ("fmt", "json"),
                ]);
            let data = self
                .http
                .json(request, 2 * 1024 * 1024, unavailable)
                .await?;
            let rows = data["recordings"].as_array().ok_or_else(unavailable)?;
            rows.iter().take(8).filter_map(parse).collect()
        };
        if self.cache.len() >= 32 {
            self.cache.pop_front();
        }
        self.cache.push_back(Entry {
            query: q,
            time: Instant::now(),
            results: results.clone(),
        });
        Ok(results)
    }
}
pub async fn search(
    State(store): State<Store>,
    h: HeaderMap,
    Json(q): Json<Query>,
) -> Result<Json<Vec<Recording>>> {
    let key = session(&h)?;
    store
        .work(move |db| user(db, &key)?.require_admin())
        .await?;
    let mut query = Query {
        title: search_text(&q.title, true)?,
        artist: search_text(&q.artist, false)?,
    };
    if let Some(id) = recording_id(&query.title)? {
        query.title = id.to_ascii_lowercase();
        query.artist.clear();
    }
    let mut lookup = STATE
        .get_or_init(|| Mutex::new(Lookup::default()))
        .try_lock()
        .map_err(|_| outbound::catalog_busy())?;
    lookup.search(query).await.map(Json)
}
