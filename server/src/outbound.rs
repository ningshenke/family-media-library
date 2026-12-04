use crate::db::{Error, Result};
use axum::http::StatusCode;
use reqwest::{Client, Url};
use std::{env, time::Duration};
use tokio::time::Instant;
pub fn http_url(raw: &str) -> Result<Url> {
    let url = Url::parse(raw).map_err(|_| Error::bad("服务网址无效"))?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.as_str().len() > 4096
    {
        return Err(Error::bad("需要不带账号信息的 HTTP(S) 网址"));
    }
    Ok(url)
}
pub(crate) fn opds_client() -> Result<Client> {
    catalog_client(concat!(
        "ReaderRS/",
        env!("CARGO_PKG_VERSION"),
        " (self-hosted reading client)"
    ))
}

pub(crate) fn catalog_client(agent: &'static str) -> Result<Client> {
    catalog_builder(agent, "SOURCE_PROXY")?
        .build()
        .map_err(Error::internal)
}

pub(crate) fn catalog_builder(
    agent: &'static str,
    proxy_env: &'static str,
) -> Result<reqwest::ClientBuilder> {
    let mut builder = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(6))
        .user_agent(agent);
    if let Ok(p) = env::var(proxy_env)
        && !p.trim().is_empty()
    {
        builder = builder.proxy(
            reqwest::Proxy::all(p.trim())
                .map_err(|_| Error::bad(format!("{proxy_env} 配置无效")))?,
        );
    }
    Ok(builder)
}

pub const CATALOG_AGENT: &str = concat!(
    "FamilyMediaLibrary/",
    env!("CARGO_PKG_VERSION"),
    " (https://github.com/ningshenke/family-media-library)"
);

pub fn catalog_busy() -> Error {
    Error(
        StatusCode::TOO_MANY_REQUESTS,
        "正在查询或资料服务要求稍后再试。".into(),
    )
}

#[derive(Default)]
pub struct CatalogRequests {
    next_request: Option<Instant>,
    backoff: Option<Instant>,
}
impl CatalogRequests {
    pub fn defer(&mut self, delay: Duration) {
        self.backoff = Some(Instant::now() + delay);
    }
    pub async fn json(
        &mut self,
        request: reqwest::RequestBuilder,
        limit: usize,
        error: fn() -> Error,
    ) -> Result<serde_json::Value> {
        if self.backoff.is_some_and(|end| end > Instant::now()) {
            return Err(catalog_busy());
        }
        if let Some(next) = self.next_request {
            tokio::time::sleep_until(next).await;
        }
        self.next_request = Some(Instant::now() + Duration::from_secs(1));
        let mut res = request
            .timeout(Duration::from_secs(12))
            .send()
            .await
            .map_err(|_| error())?;
        if matches!(res.status().as_u16(), 429 | 503) {
            let delay = res
                .headers()
                .get("retry-after")
                .and_then(|s| s.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(60)
                .clamp(1, 86400);
            self.backoff = Some(Instant::now() + Duration::from_secs(delay));
            return Err(catalog_busy());
        }
        if !res.status().is_success() || res.content_length().is_some_and(|n| n > limit as u64) {
            return Err(error());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| error())? {
            if chunk.len() > limit - bytes.len() {
                return Err(error());
            }
            bytes.extend_from_slice(&chunk);
        }
        self.next_request = Some(Instant::now() + Duration::from_millis(1100));
        serde_json::from_slice(&bytes).map_err(|_| error())
    }
}
