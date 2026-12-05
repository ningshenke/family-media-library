use super::*;
use serde::de::DeserializeOwned;
use std::collections::{BTreeSet, VecDeque};
use std::time::Duration;

pub(crate) struct Network {
    pub client: reqwest::Client,
    pub scans: tokio::sync::Semaphore,
    pub probes: tokio::sync::Semaphore,
    pub transfers: std::sync::Arc<tokio::sync::Semaphore>,
}
impl Network {
    pub fn new() -> Result<Self> {
        Ok(Self {
            client: crate::outbound::catalog_builder(crate::outbound::CATALOG_AGENT, "NAS_PROXY")?
                .no_gzip()
                .build()
                .map_err(Error::internal)?,
            scans: tokio::sync::Semaphore::new(1),
            probes: tokio::sync::Semaphore::new(1),
            transfers: std::sync::Arc::new(tokio::sync::Semaphore::new(12)),
        })
    }
}
pub(super) fn unavailable() -> Error {
    Error(
        StatusCode::BAD_GATEWAY,
        "OpenList 未返回可用数据，请核对连接、目录或挂载状态。".into(),
    )
}
pub(super) fn component(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 512
        && !matches!(name, "." | "..")
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control)
}
pub(super) fn directory(path: &str) -> bool {
    path == "/"
        || path.len() <= 4096
            && path
                .strip_prefix('/')
                .is_some_and(|s| s.split('/').all(component))
}
pub(super) fn mime(name: &str) -> Option<&'static str> {
    Some(
        match name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
            "mp4" | "m4v" => "video/mp4",
            "mkv" => "video/x-matroska",
            "webm" => "video/webm",
            "mov" => "video/quicktime",
            "avi" => "video/x-msvideo",
            "ts" | "m2ts" => "video/mp2t",
            "mpg" | "mpeg" => "video/mpeg",
            "mp3" => "audio/mpeg",
            "m4a" | "m4b" => "audio/mp4",
            "aac" => "audio/aac",
            "flac" => "audio/flac",
            "wav" => "audio/wav",
            "ogg" | "oga" | "opus" => "audio/ogg",
            _ => return None,
        },
    )
}
#[derive(Deserialize)]
struct Envelope<T> {
    code: i64,
    data: Option<T>,
}
#[derive(Deserialize)]
pub(super) struct Entry {
    pub name: String,
    pub size: i64,
    pub is_dir: bool,
    pub modified: String,
}
#[derive(Deserialize)]
struct Page {
    content: Option<Vec<Entry>>,
    total: usize,
}
#[derive(Deserialize)]
pub(super) struct Resolved {
    #[serde(flatten)]
    pub file: Entry,
    pub raw_url: String,
}
impl Network {
    async fn api<T: DeserializeOwned>(&self, c: &Config, endpoint: &str, body: Value) -> Result<T> {
        let url = format!("{}/api/fs/{}", c.base, endpoint);
        let mut req = self
            .client
            .post(url)
            .timeout(Duration::from_secs(15))
            .header("content-type", "application/json")
            .body(body.to_string());
        if !c.token.is_empty() {
            req = req.header("authorization", &c.token);
        }
        let mut res = req.send().await.map_err(|_| unavailable())?;
        if !res.status().is_success() {
            return Err(unavailable());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| unavailable())? {
            if chunk.len() > 2 * 1024 * 1024 - bytes.len() {
                return Err(unavailable());
            }
            bytes.extend_from_slice(&chunk);
        }
        // Error envelopes can contain a different data shape.
        let env: Envelope<Value> = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
        match env.code {
            200 => {
                serde_json::from_value(env.data.ok_or_else(unavailable)?).map_err(|_| unavailable())
            }
            401 | 403 => Err(Error(
                StatusCode::BAD_GATEWAY,
                "OpenList 拒绝读取，请核对令牌、目录权限和目录密码。".into(),
            )),
            _ => Err(unavailable()),
        }
    }
    async fn page(&self, c: &Config, path: &str, page: usize) -> Result<Page> {
        self.api(
            c,
            "list",
            json!({"path":path,"password":c.password,"page":page,"per_page":200,"refresh":false}),
        )
        .await
    }
    pub(super) async fn validate(&self, c: &Config) -> Result<()> {
        let p = self.page(c, &c.root, 1).await?;
        if p.total > 0 && p.content.as_ref().is_none_or(Vec::is_empty) {
            return Err(unavailable());
        }
        Ok(())
    }
    pub(super) async fn resolve(&self, c: &Config, path: &str) -> Result<Resolved> {
        self.api(c, "get", json!({"path":path,"password":c.password}))
            .await
    }
    pub(super) async fn snapshot(&self, c: &Config) -> Result<(Vec<File>, Vec<File>)> {
        let mut dirs = VecDeque::from([(c.root.clone(), 0)]);
        let mut files = Vec::new();
        let mut assets = Vec::new();
        let mut objects = 0;
        let mut path_bytes = 0;
        while let Some((dir, depth)) = dirs.pop_front() {
            let mut names = BTreeSet::new();
            let mut expected = None;
            for page in 1..=501 {
                let p = self.page(c, &dir, page).await?;
                let rows = p.content.unwrap_or_default();
                if p.total > 100_000
                    || expected.is_some_and(|n| n != p.total)
                    || rows.len() > 200
                    || (rows.is_empty() && names.len() != p.total)
                {
                    return Err(unavailable());
                }
                expected = Some(p.total);
                objects += rows.len();
                if objects > 100_000 {
                    return Err(Error::bad(
                        "目录超过单次扫描的十万项上限，请选择较小的根目录",
                    ));
                }
                for item in rows {
                    if !component(&item.name) || !names.insert(item.name.clone()) {
                        return Err(unavailable());
                    }
                    let path = format!("{}/{}", dir.trim_end_matches('/'), item.name);
                    path_bytes += path.len();
                    if path_bytes > 64 * 1024 * 1024 {
                        return Err(Error::bad("扫描路径总量过大，请选择较小的根目录"));
                    }
                    if path.len() > 4096 || depth >= 64 {
                        return Err(Error::bad("远端目录过深或路径过长"));
                    }
                    if item.is_dir {
                        dirs.push_back((path, depth + 1));
                    } else if let Some(mime) =
                        mime(&item.name).or_else(|| sidecars::format(&item.name))
                        && item.size > 0
                    {
                        let id = auth::digest(
                            &serde_json::to_vec(&(&c.id, &path, item.size, &item.modified))
                                .map_err(Error::internal)?,
                        );
                        let output = if mime.contains('/') {
                            &mut files
                        } else {
                            &mut assets
                        };
                        output.push(File {
                            id,
                            path,
                            name: item.name,
                            mime: mime.into(),
                            size: item.size,
                            modified: item.modified,
                        });
                    }
                }
                if names.len() == p.total {
                    break;
                }
                if names.len() > p.total || page == 501 {
                    return Err(unavailable());
                }
            }
        }
        Ok((files, assets))
    }
}
