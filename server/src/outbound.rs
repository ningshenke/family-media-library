use crate::db::{Error, Result};
use reqwest::{Client, Url};
use std::{env, time::Duration};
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
    let mut builder = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(6))
        .user_agent(agent);
    if let Ok(p) = env::var("SOURCE_PROXY")
        && !p.trim().is_empty()
    {
        builder = builder
            .proxy(reqwest::Proxy::all(p.trim()).map_err(|_| Error::bad("SOURCE_PROXY 配置无效"))?);
    }
    builder.build().map_err(Error::internal)
}
