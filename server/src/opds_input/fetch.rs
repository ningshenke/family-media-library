use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::aead::{Aad, Nonce};
use std::sync::Arc;
use tokio::sync::OwnedSemaphorePermit;

pub(super) struct Remote {
    pub uid: i64,
    pub id: String,
    pub url: Url,
    pub origins: Vec<String>,
    pub revision: i64,
    pub username: Option<String>,
    pub password: Option<String>,
    pub generation: String,
}
impl Remote {
    pub fn same(&self, other: &Self) -> bool {
        self.uid == other.uid
            && self.id == other.id
            && self.revision == other.revision
            && self.generation == other.generation
    }
    fn aad(&self) -> String {
        format!(
            "{}:{}:{}:{}",
            self.uid, self.id, self.revision, self.generation
        )
    }
    pub fn link(&self, base: &Url, raw: &str, file: bool) -> Result<Url> {
        if raw.trim().is_empty() {
            return Err(Error::bad("目录返回空链接"));
        }
        let mut url = base.join(raw).map_err(|_| Error::bad("无效的目录链接"))?;
        url.set_fragment(None);
        http_url(url.as_str())?;
        if url.origin() != self.url.origin()
            && !(file && self.origins.contains(&url.origin().ascii_serialization()))
        {
            return Err(Error::bad("此链接的站点未被目录管理员允许"));
        }
        Ok(url)
    }
}
#[derive(Serialize, Deserialize)]
pub(super) enum Target {
    Feed {
        url: String,
    },
    File {
        url: String,
        ext: String,
        title: String,
        author: String,
        hash: Option<String>,
    },
}
impl Input {
    pub(super) fn permit(&self) -> Result<OwnedSemaphorePermit> {
        Arc::clone(&self.slots).try_acquire_owned().map_err(|_| {
            Error(
                StatusCode::TOO_MANY_REQUESTS,
                "目录正在处理其他请求，请稍后重试".into(),
            )
        })
    }
    pub(super) fn seal(&self, cfg: &Remote, target: Target) -> Result<String> {
        let nonce = rand::random::<[u8; 12]>();
        let mut bytes = serde_json::to_vec(&(now() + 3600, target)).map_err(Error::internal)?;
        self.key
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(cfg.aad().as_bytes()),
                &mut bytes,
            )
            .map_err(|_| Error::internal("无法生成目录引用"))?;
        Ok(URL_SAFE_NO_PAD.encode([nonce.as_slice(), &bytes].concat()))
    }
    pub(super) fn read(&self, cfg: &Remote, s: &str) -> Result<Target> {
        let mut bytes = URL_SAFE_NO_PAD.decode(s).map_err(|_| invalid())?;
        if bytes.len() < 28 {
            return Err(invalid());
        }
        let (nonce, body) = bytes.split_at_mut(12);
        let decoded = self
            .key
            .open_in_place(
                Nonce::try_assume_unique_for_key(nonce).map_err(|_| invalid())?,
                Aad::from(cfg.aad().as_bytes()),
                body,
            )
            .map_err(|_| invalid())?;
        let (expiry, target): (u64, Target) =
            serde_json::from_slice(decoded).map_err(|_| invalid())?;
        if now() >= expiry {
            return Err(invalid());
        }
        Ok(target)
    }
    pub(super) async fn response(
        &self,
        cfg: &Remote,
        mut url: Url,
        file: bool,
    ) -> Result<reqwest::Response> {
        for _ in 0..5 {
            cfg.link(&cfg.url, url.as_str(), file)?;
            let mut req = self
                .client
                .get(url.clone())
                .timeout(Duration::from_secs(if file { 600 } else { 25 }));
            if url.origin() == cfg.url.origin()
                && let Some(name) = &cfg.username
            {
                req = req.basic_auth(name, cfg.password.as_deref())
            }
            let res = req.send().await.map_err(|_| {
                Error(
                    StatusCode::BAD_GATEWAY,
                    "无法连接外部目录，请检查站点和出站代理".into(),
                )
            })?;
            if res.status().is_redirection() {
                let next = res
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|s| s.to_str().ok())
                    .ok_or_else(|| Error::bad("目录重定向缺少地址"))?;
                url = cfg.link(&url, next, file)?;
                continue;
            }
            if !res.status().is_success() {
                return Err(Error(
                    StatusCode::BAD_GATEWAY,
                    format!(
                        "外部目录返回 HTTP {}，请检查目录凭据或文件访问权限",
                        res.status().as_u16()
                    ),
                ));
            }
            return Ok(res);
        }
        Err(Error::bad("外部目录重定向过多"))
    }
    pub(super) async fn document(&self, cfg: &Remote, url: Url) -> Result<(Url, String)> {
        let mut res = self.response(cfg, url, false).await?;
        let mut buf = Vec::new();
        let limit = 4 * 1024 * 1024;
        while let Some(chunk) = res.chunk().await.map_err(|_| Error::bad("目录传输中断"))? {
            if buf.len() + chunk.len() > limit {
                return Err(Error::bad("目录超过 4 MiB"));
            }
            buf.extend_from_slice(&chunk);
        }
        let raw = String::from_utf8(buf).map_err(|_| Error::bad("目录必须使用 UTF-8 编码"))?;
        Ok((res.url().clone(), raw))
    }
}
