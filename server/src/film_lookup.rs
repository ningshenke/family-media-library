use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    outbound,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::VecDeque, sync::OnceLock, time::Duration};
use tokio::{sync::Mutex, time::Instant};

const API: &str = "https://www.wikidata.org/w/api.php";
const LANGUAGES: &[&str] = &["zh-hans", "zh-cn", "zh", "zh-hant", "zh-tw", "en", "ja"];
const AGENT: &str = concat!(
    "FamilyMediaLibrary/",
    env!("CARGO_PKG_VERSION"),
    " (https://github.com/ningshenke/family-media-library)"
);
const BYTE_LIMIT: usize = 5 * 1024 * 1024;
const CACHE_TTL: Duration = Duration::from_secs(900);
const WORK_TYPES: &str = "haswbstatement:P4947|P4983|P31=Q11424|P31=Q5398426|P31=Q20650540";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Query {
    query: String,
}

#[derive(Clone, Serialize)]
pub struct Candidate {
    id: String,
    title: String,
    description: String,
    year: Option<u16>,
    genres: Vec<String>,
    directors: Vec<String>,
}

struct CacheEntry {
    term: String,
    fetched: Instant,
    candidates: Vec<Candidate>,
}

#[derive(Default)]
struct Lookup {
    entries: VecDeque<CacheEntry>,
    next_request: Option<Instant>,
    backoff: Option<Instant>,
}

static LOOKUP: OnceLock<Mutex<Lookup>> = OnceLock::new();

fn busy() -> Error {
    Error(
        StatusCode::TOO_MANY_REQUESTS,
        "正在查询或资料服务要求稍后再试。".into(),
    )
}
fn unavailable() -> Error {
    Error(
        StatusCode::BAD_GATEWAY,
        "Wikidata 暂时无法提供资料，请稍后重试或手工填写。".into(),
    )
}

fn title_query(text: &str) -> Result<String> {
    if text.chars().count() > 120 || text.chars().any(char::is_control) {
        return Err(Error::bad("查询片名最多 120 个字，且不能含控制字符"));
    }
    // Quotes, backslashes and @ delimit the inlabel operator. Keep only title text inside it.
    let clean = text
        .replace(['"', '\\', '@'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if !clean.chars().any(char::is_alphanumeric) {
        return Err(Error::bad("请输入要查询的片名"));
    }
    Ok(clean)
}

fn entity_id(s: &str) -> bool {
    s.strip_prefix('Q')
        .is_some_and(|n| !n.is_empty() && n.len() <= 16 && n.bytes().all(|b| b.is_ascii_digit()))
}

fn localized(entity: &Value, key: &str) -> String {
    LANGUAGES
        .iter()
        .find_map(|&lang| {
            entity[key][lang]["value"]
                .as_str()
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_default()
        .to_owned()
}

fn claims<'a>(entity: &'a Value, property: &str) -> impl Iterator<Item = &'a Value> {
    entity["claims"][property]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["rank"] != "deprecated")
        .filter_map(|c| c["mainsnak"].get("datavalue")?.get("value"))
}

fn references(entity: &Value, property: &str, limit: usize) -> Vec<String> {
    let mut ids = Vec::new();
    for id in claims(entity, property)
        .filter_map(|v| v["id"].as_str())
        .filter(|s| entity_id(s))
    {
        if !ids.iter().any(|s| s == id) {
            ids.push(id.to_owned());
        }
        if ids.len() == limit {
            break;
        }
    }
    ids
}

fn release_year(entity: &Value) -> Option<u16> {
    // Represent the earliest documented release, regardless of territory or later reissues.
    claims(entity, "P577")
        .filter_map(|v| {
            if v["precision"].as_u64()? < 9 {
                return None;
            }
            let text = v["time"].as_str()?.strip_prefix('+')?.split('-').next()?;
            text.parse::<u16>().ok().filter(|n| (1..=9999).contains(n))
        })
        .min()
}

struct Work {
    candidate: Candidate,
    genres: Vec<String>,
    directors: Vec<String>,
}

impl Lookup {
    async fn fetch(&mut self, client: &Client, params: &[(&str, &str)]) -> Result<Value> {
        if self.backoff.is_some_and(|end| end > Instant::now()) {
            return Err(busy());
        }
        if let Some(next) = self.next_request {
            tokio::time::sleep_until(next).await;
        }
        self.next_request = Some(Instant::now() + Duration::from_secs(1));
        let mut res = client
            .get(API)
            .query(&[("format", "json"), ("maxlag", "5")])
            .query(params)
            .timeout(Duration::from_secs(12))
            .send()
            .await
            .map_err(|_| unavailable())?;
        if matches!(res.status().as_u16(), 429 | 503) {
            let delay = res
                .headers()
                .get("retry-after")
                .and_then(|s| s.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(60)
                .clamp(1, 86400);
            self.backoff = Some(Instant::now() + Duration::from_secs(delay));
            return Err(busy());
        }
        if !res.status().is_success() || res.content_length().is_some_and(|n| n > BYTE_LIMIT as u64)
        {
            return Err(unavailable());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| unavailable())? {
            if chunk.len() > BYTE_LIMIT - bytes.len() {
                return Err(unavailable());
            }
            bytes.extend_from_slice(&chunk);
        }
        let data: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
        if data["error"]["code"] == "maxlag" {
            self.backoff = Some(Instant::now() + Duration::from_secs(10));
            return Err(busy());
        }
        if data.get("error").is_some() {
            return Err(unavailable());
        }
        Ok(data)
    }

    async fn entities(&mut self, client: &Client, ids: &[String], props: &str) -> Result<Value> {
        let data = self
            .fetch(
                client,
                &[
                    ("action", "wbgetentities"),
                    ("ids", &ids.join("|")),
                    ("props", props),
                    ("languages", &LANGUAGES.join("|")),
                ],
            )
            .await?;
        data.get("entities")
            .filter(|v| v.is_object())
            .cloned()
            .ok_or_else(unavailable)
    }

    async fn search(&mut self, term: &str) -> Result<Vec<Candidate>> {
        self.entries.retain(|e| e.fetched.elapsed() < CACHE_TTL);
        if let Some(hit) = self.entries.iter().find(|e| e.term == term) {
            return Ok(hit.candidates.clone());
        }
        let client = outbound::catalog_client(AGENT)?;
        let expression = format!("inlabel:\"{term}@*\" {WORK_TYPES}");
        let found = self
            .fetch(
                &client,
                &[
                    ("action", "query"),
                    ("list", "search"),
                    ("srlimit", "6"),
                    ("srnamespace", "0"),
                    ("srprop", ""),
                    ("srsearch", &expression),
                ],
            )
            .await?;
        let rows = found["query"]["search"]
            .as_array()
            .ok_or_else(unavailable)?;
        let ids: Vec<_> = rows
            .iter()
            .filter_map(|r| r["title"].as_str())
            .filter(|s| entity_id(s))
            .take(6)
            .map(str::to_owned)
            .collect();
        let mut works = Vec::new();
        let mut related = Vec::new();
        if !ids.is_empty() {
            let detail = self
                .entities(&client, &ids, "labels|descriptions|claims")
                .await?;
            for id in ids {
                let entity = &detail[&id];
                let title = localized(entity, "labels");
                if title.is_empty() {
                    continue;
                }
                let genres = references(entity, "P136", 5);
                let directors = references(entity, "P57", 2);
                for ref_id in genres.iter().chain(&directors) {
                    if !related.contains(ref_id) {
                        related.push(ref_id.clone());
                    }
                }
                let candidate = Candidate {
                    id,
                    title,
                    description: localized(entity, "descriptions"),
                    year: release_year(entity),
                    genres: Vec::new(),
                    directors: Vec::new(),
                };
                works.push(Work {
                    candidate,
                    genres,
                    directors,
                });
            }
        }
        if !related.is_empty() {
            let labels = self.entities(&client, &related, "labels").await?;
            let resolve = |ids: &[String]| {
                ids.iter()
                    .map(|id| localized(&labels[id], "labels"))
                    .filter(|s| !s.is_empty())
                    .collect()
            };
            for work in &mut works {
                work.candidate.genres = resolve(&work.genres);
                work.candidate.directors = resolve(&work.directors);
            }
        }
        let candidates: Vec<_> = works.into_iter().map(|w| w.candidate).collect();
        if self.entries.len() >= 32 {
            self.entries.pop_front();
        }
        self.entries.push_back(CacheEntry {
            term: term.to_owned(),
            fetched: Instant::now(),
            candidates: candidates.clone(),
        });
        Ok(candidates)
    }
}

pub async fn search(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<Query>,
) -> Result<Json<Vec<Candidate>>> {
    let key = session(&headers)?;
    store
        .work(move |db| user(db, &key)?.require_admin())
        .await?;
    let term = title_query(&input.query)?;
    let mut lookup = LOOKUP
        .get_or_init(|| Mutex::new(Lookup::default()))
        .try_lock()
        .map_err(|_| busy())?;
    lookup.search(&term).await.map(Json)
}
