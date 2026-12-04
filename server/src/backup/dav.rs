use super::{Job, archive::MAX_LIMIT};
use crate::db::{Error, Result};
use reqwest::{Client, Method, RequestBuilder, StatusCode, Url, header};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};
use tokio::{fs::File, io::AsyncWriteExt};

#[derive(Serialize, Deserialize, Clone)]
pub struct Config {
    pub url: String,
    pub username: String,
    pub password: String,
    pub limit_mib: u64,
}
impl Config {
    pub fn validate(&mut self) -> Result<Url> {
        let mut u = crate::outbound::http_url(self.url.trim())?;
        let local = matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        if (u.scheme() != "https" && !local) || u.query().is_some() || u.fragment().is_some() {
            return Err(Error::bad(
                "WebDAV 目录需要 HTTPS 地址，回环地址可用 HTTP；请移除查询和片段",
            ));
        }
        if self.username.is_empty()
            || self.username.contains(':')
            || self.password.is_empty()
            || self.username.len() > 256
            || self.password.len() > 2048
            || self
                .username
                .chars()
                .chain(self.password.chars())
                .any(char::is_control)
        {
            return Err(Error::bad("请填写有效的 WebDAV 用户名和密码"));
        }
        if self.limit_mib == 0 || self.limit_mib > MAX_LIMIT / (1024 * 1024) {
            return Err(Error::bad("备份上限应为 1 至 4095 MiB"));
        }
        if !u.path().ends_with('/') {
            u.path_segments_mut()
                .map_err(|_| Error::bad("WebDAV 地址无效"))?
                .push("");
        }
        self.url = u.to_string();
        Ok(u)
    }
    pub fn limit(&self) -> u64 {
        self.limit_mib * 1024 * 1024
    }
}
pub fn name(raw: &str) -> Result<&str> {
    if raw.len() > 124
        || !raw.ends_with(".zip")
        || !raw
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        || !raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err(Error::bad(
            "远端文件名需以字母或数字开头，使用字母、数字、点、短横线或下划线，并以 .zip 结尾",
        ));
    }
    Ok(raw)
}
pub struct Dav {
    client: Client,
    base: Url,
    config: Config,
}
fn net_error() -> Error {
    Error(
        StatusCode::BAD_GATEWAY,
        "WebDAV 连接或传输失败，请检查证书、地址和出站网络".into(),
    )
}
fn status_error(verb: &str, status: StatusCode) -> Error {
    Error(
        StatusCode::BAD_GATEWAY,
        format!("WebDAV {verb} 返回 HTTP {}", status.as_u16()),
    )
}
impl Dav {
    pub fn new(mut config: Config) -> Result<Self> {
        let base = config.validate()?;
        let mut client = Client::builder()
            .no_proxy()
            .no_gzip()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(1800));
        if let Some(path) = std::env::var_os("WEBDAV_CA_FILE").filter(|v| !v.is_empty()) {
            let pem = std::fs::read(path)?;
            let cert = reqwest::Certificate::from_pem(&pem)
                .map_err(|_| Error::bad("WebDAV CA 文件无效"))?;
            client = client.add_root_certificate(cert);
        }
        if let Ok(proxy) = std::env::var("WEBDAV_PROXY")
            && !proxy.trim().is_empty()
        {
            client = client
                .proxy(reqwest::Proxy::all(&proxy).map_err(|_| Error::bad("WEBDAV_PROXY 无效"))?)
        }
        Ok(Self {
            client: client.build().map_err(|_| net_error())?,
            base,
            config,
        })
    }
    fn request(&self, method: Method, url: &Url) -> RequestBuilder {
        self.client
            .request(method, url.clone())
            .basic_auth(&self.config.username, Some(&self.config.password))
            .header(header::ACCEPT_ENCODING, "identity")
    }
    fn child(&self, n: &str) -> Result<Url> {
        self.base.join(n).map_err(|_| Error::bad("远端路径无效"))
    }
    async fn vacant(&self, url: &Url) -> Result<()> {
        let res = self
            .request(Method::HEAD, url)
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|_| net_error())?;
        match res.status() {
            StatusCode::NOT_FOUND => Ok(()),
            s if s.is_success() => Err(Error::conflict("远端文件已存在，请改用其他名称")),
            s => Err(status_error("HEAD", s)),
        }
    }
    async fn read(
        &self,
        url: &Url,
        mut file: Option<&mut File>,
        limit: u64,
        job: &Job,
    ) -> Result<(u64, String)> {
        job.check()?;
        let mut res = job
            .interrupt(self.request(Method::GET, url).send())
            .await?
            .map_err(|_| net_error())?;
        if res.status() != StatusCode::OK {
            return Err(status_error("GET", res.status()));
        }
        if res.content_length().is_some_and(|n| n > limit) {
            return Err(Error::bad("远端备份超过大小上限"));
        }
        let mut count = 0;
        let mut sha = Sha256::new();
        while let Some(chunk) = job.interrupt(res.chunk()).await?.map_err(|_| net_error())? {
            job.check()?;
            count += chunk.len() as u64;
            if count > limit {
                return Err(Error::bad("远端备份超过大小上限"));
            }
            sha.update(&chunk);
            if let Some(out) = file.as_deref_mut() {
                out.write_all(&chunk).await?
            }
        }
        Ok((count, hex::encode(sha.finalize())))
    }
    pub async fn download(
        &self,
        remote: &str,
        dest: &Path,
        expected: &str,
        job: &Job,
    ) -> Result<()> {
        let url = self.child(name(remote)?)?;
        if !super::archive::hex_hash(expected) {
            return Err(Error::bad("请提供上传时独立记录的备份 SHA-256"));
        }
        let mut out = File::from_std(super::archive::private_file(dest)?);
        let (_, sha) = self
            .read(&url, Some(&mut out), self.config.limit(), job)
            .await?;
        if !sha.eq_ignore_ascii_case(expected) {
            return Err(Error::bad("远端备份与指定的 SHA-256 不符"));
        }
        out.sync_all().await?;
        Ok(())
    }
    pub async fn upload(
        &self,
        remote: &str,
        path: &Path,
        bytes: u64,
        hash: &str,
        job: &Job,
    ) -> Result<()> {
        let final_url = self.child(name(remote)?)?;
        if bytes > self.config.limit() {
            return Err(Error::bad("备份包超过 WebDAV 上限"));
        }
        job.interrupt(self.vacant(&final_url)).await??;
        for attempt in 0..3 {
            job.check()?;
            let temporary = self.child(&format!(".reader-upload-{}.zip", crate::auth::token()))?;
            job.phase("正在上传临时文件");
            let body = File::open(path).await?;
            let put = self
                .request(Method::PUT, &temporary)
                .header(header::IF_NONE_MATCH, "*")
                .header(header::CONTENT_TYPE, "application/zip")
                .header(header::CONTENT_LENGTH, bytes)
                .body(body)
                .send();
            let result = match job.interrupt(put).await {
                Ok(result) => result,
                Err(err) => {
                    self.cleanup(&temporary).await;
                    return Err(err);
                }
            };
            let status = result.as_ref().ok().map(reqwest::Response::status);
            if !status.is_some_and(|s| s.is_success()) {
                if status == Some(StatusCode::PRECONDITION_FAILED) {
                    return Err(Error::conflict("远端临时文件已存在"));
                }
                let retry =
                    status.is_none_or(|s| matches!(s.as_u16(), 408 | 429 | 500 | 502 | 503 | 504));
                if retry {
                    self.cleanup(&temporary).await;
                }
                if retry && attempt < 2 {
                    tokio::time::sleep(Duration::from_millis(250 * (attempt + 1))).await;
                    continue;
                }
                return Err(status.map_or_else(net_error, |s| status_error("PUT", s)));
            }
            let publish = async {
                job.phase("正在从远端读回并核对摘要");
                let (n, actual) = self.read(&temporary, None, bytes, job).await?;
                if n != bytes || actual != hash {
                    return Err(Error::bad("远端临时文件的长度或 SHA-256 不符"));
                }
                job.check()?;
                job.phase("正在发布已校验的备份");
                let moved = self
                    .request(
                        Method::from_bytes(b"MOVE").expect("valid HTTP method"),
                        &temporary,
                    )
                    .header("destination", final_url.as_str())
                    .header("overwrite", "F")
                    .timeout(Duration::from_secs(60))
                    .send()
                    .await
                    .map_err(|_| Error::conflict("MOVE 回执缺失，请按名称和摘要核对远端文件"))?;
                match moved.status() {
                    StatusCode::CREATED | StatusCode::NO_CONTENT => {
                        // Some WebDAV servers acknowledge a successful new MOVE with 204.
                        // Once published, cancellation cannot undo it. Read the final name independently.
                        job.phase("正在核对正式文件名和远端摘要");
                        let verified=self.read(&final_url,None,bytes,&Job::new()).await;
                        if verified.is_ok_and(|(count,sha)|count==bytes&&sha==hash){Ok(())}else{
                            Err(Error::conflict("MOVE 已响应，正式文件的摘要未能确认。请按原名称和 SHA-256 核对远端文件"))
                        }
                    },
                    StatusCode::PRECONDITION_FAILED => Err(Error::conflict("远端同名备份已存在")),
                    s => Err(status_error("MOVE；请核对远端状态", s)),
                }
            }
            .await;
            if publish.is_err() {
                self.cleanup(&temporary).await;
            }
            return publish;
        }
        unreachable!()
    }
    async fn cleanup(&self, url: &Url) {
        if !self
            .request(Method::DELETE, url)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .is_ok_and(|r| r.status().is_success() || r.status() == StatusCode::NOT_FOUND)
        {
            eprintln!(
                "WebDAV 临时上传未确认清理：{}",
                url.path_segments()
                    .and_then(|mut s| s.next_back())
                    .unwrap_or("")
            );
        }
    }
}
