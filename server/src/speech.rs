use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    library::available,
    locator::Locator,
    outbound::http_url,
};
use axum::{
    Json,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::Response,
};
use reqwest::{Client, Url};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, time::Duration};
use tokio::sync::Semaphore;

pub struct Speech {
    endpoint: Url,
    client: Client,
    model: String,
    voices: Vec<String>,
    format: String,
    slots: Semaphore,
}

fn setting(name: &str, default: &str) -> String {
    env::var(name)
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| default.into())
}

impl Speech {
    pub fn configured() -> Result<Option<Self>> {
        let address = setting("TTS_URL", "");
        if address.is_empty() {
            return Ok(None);
        }
        let endpoint = http_url(&address)?;
        let voices: Vec<String> = setting("TTS_VOICES", "alloy")
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        if voices.is_empty() || voices.len() > 100 || voices.iter().any(|v| v.len() > 150) {
            return Err(Error::bad("TTS_VOICES 需要 1 到 100 个音色名称"));
        }
        let format = setting("TTS_FORMAT", "mp3");
        if !matches!(format.as_str(), "wav" | "mp3") {
            return Err(Error::bad("TTS_FORMAT 需要 wav 或 mp3"));
        }
        let mut defaults = HeaderMap::new();
        let key = setting("TTS_API_KEY", "");
        if !key.is_empty() {
            let mut value = header::HeaderValue::from_str(&format!("Bearer {key}"))
                .map_err(|_| Error::bad("TTS_API_KEY 格式无效"))?;
            value.set_sensitive(true);
            defaults.insert(header::AUTHORIZATION, value);
        }
        let mut client = Client::builder()
            .no_proxy()
            .default_headers(defaults)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(45));
        if let Some(proxy) = env::var("TTS_PROXY").ok().filter(|s| !s.is_empty()) {
            client =
                client.proxy(reqwest::Proxy::all(proxy).map_err(|_| Error::bad("TTS_PROXY 无效"))?);
        }
        Ok(Some(Self {
            endpoint,
            client: client.build().map_err(Error::internal)?,
            model: setting("TTS_MODEL", "tts-1"),
            voices,
            format,
            slots: Semaphore::new(4),
        }))
    }
}

pub async fn options(State(store): State<Store>, h: HeaderMap) -> Result<Json<Value>> {
    let key = session(&h)?;
    store
        .work(move |db| {
            user(db, &key)?;
            Ok(())
        })
        .await?;
    Ok(Json(
        json!({"nativeNarrationVersion":1,"voices":store.speech.as_ref().map(|s| &s.voices).into_iter().flatten().collect::<Vec<_>>()}),
    ))
}

#[derive(Deserialize)]
pub struct Passage {
    #[serde(flatten)]
    at: Locator,
    length: usize,
    correction_revision: Option<i64>,
    voice: String,
    speed: f64,
}

pub async fn synthesize(
    State(store): State<Store>,
    Path(book): Path<String>,
    h: HeaderMap,
    Json(input): Json<Passage>,
) -> Result<Response> {
    let key = session(&h)?;
    if !(1..=240).contains(&input.length) || !(0.5..=2.0).contains(&input.speed) {
        return Err(Error::bad("朗读范围或语速无效"));
    }
    let text = store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            available(&tx, uid, &book)?;
            let body = if let Some(revision) = input.correction_revision {
                crate::corrections::project_page(&tx, uid, &book, input.at.page, revision)?.text
            } else {
                input.at.checked_body(&tx, &book)?
            };
            let sentence: String = body
                .chars()
                .skip(input.at.offset as usize)
                .take(input.length)
                .collect();
            if sentence.chars().count() != input.length || sentence.trim().is_empty() {
                return Err(Error::bad("朗读选段无效"));
            }
            Ok(sentence)
        })
        .await?;
    let service = store.speech.as_ref().ok_or_else(|| {
        Error(
            StatusCode::SERVICE_UNAVAILABLE,
            "管理员尚未配置 HTTP 朗读服务".into(),
        )
    })?;
    if !service.voices.contains(&input.voice) {
        return Err(Error::bad("该朗读音色不可用"));
    }
    let _slot = service.slots.try_acquire().map_err(|_| {
        Error(
            StatusCode::TOO_MANY_REQUESTS,
            "朗读服务繁忙，请稍后重试".into(),
        )
    })?;
    let payload = json!({"model":service.model,"voice":input.voice,"input":text,"speed":input.speed,"response_format":service.format});
    let mut reply = service
        .client
        .post(service.endpoint.clone())
        .header(header::CONTENT_TYPE, "application/json")
        .body(serde_json::to_vec(&payload).map_err(Error::internal)?)
        .send()
        .await
        .map_err(|_| upstream("朗读服务连接失败或超时"))?;
    if !reply.status().is_success() {
        return Err(upstream(&format!(
            "朗读服务返回 HTTP {}",
            reply.status().as_u16()
        )));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = reply
        .chunk()
        .await
        .map_err(|_| upstream("朗读音频传输中断"))?
    {
        if bytes.len() + chunk.len() > 8 * 1024 * 1024 {
            return Err(upstream("单段朗读音频超过 8 MiB"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let mime = match service.format.as_str() {
        "wav" if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") => "audio/wav",
        "mp3"
            if bytes.starts_with(b"ID3")
                || bytes.first() == Some(&0xff)
                    && bytes.get(1).is_some_and(|v| v & 0xe0 == 0xe0) =>
        {
            "audio/mpeg"
        }
        _ => return Err(upstream("朗读服务返回的音频格式与部署设置不符")),
    };
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .body(Body::from(bytes))
        .map_err(Error::internal)
}
fn upstream(message: &str) -> Error {
    Error(StatusCode::BAD_GATEWAY, message.into())
}
