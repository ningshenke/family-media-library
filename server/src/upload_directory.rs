use crate::{
    auth::{session, user},
    book_upload::uploader,
    db::{Error, Result, Store},
    library::portable_name,
    originals::{Kind, directory},
    upload_io::{absent, ordinary},
};
use axum::{
    Json,
    extract::{Path as ApiPath, Query, State},
    http::HeaderMap,
};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

fn validate(relative: &str) -> Result<()> {
    if relative.len() > 2048 {
        return Err(Error::bad("目录路径过长"));
    }
    if !relative.is_empty() {
        for component in relative.split('/') {
            portable_name(component)?;
        }
    }
    Ok(())
}

pub fn relative(directory: &str, name: &str) -> String {
    if directory.is_empty() {
        name.to_owned()
    } else {
        format!("{directory}/{name}")
    }
}

pub struct Directory {
    path: PathBuf,
    #[cfg(target_os = "linux")]
    _handle: fs::File,
}

impl Directory {
    pub fn open(root: &Path, relative: &str) -> Result<Self> {
        validate(relative)?;
        Self::existing(root, relative)
    }
    pub fn existing(root: &Path, relative: &str) -> Result<Self> {
        if !relative.is_empty()
            && relative.split('/').any(|part| {
                let mut components = Path::new(part).components();
                !matches!(components.next(), Some(std::path::Component::Normal(_)))
                    || components.next().is_some()
            })
        {
            return Err(Error::bad("无效的库内路径"));
        }
        let unavailable =
            |_: std::io::Error| Error::conflict("目标目录已经变化或无法访问，请重新选择");
        #[cfg(target_os = "linux")]
        {
            use std::os::{fd::AsRawFd, unix::fs::OpenOptionsExt};
            let mut options = fs::OpenOptions::new();
            options
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW);
            let mut handle = options.open(root).map_err(unavailable)?;
            let fd_path =
                |file: &fs::File| PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd()));
            for component in relative.split('/').filter(|s| !s.is_empty()) {
                handle = options
                    .open(fd_path(&handle).join(component))
                    .map_err(unavailable)?;
            }
            Ok(Self {
                path: fd_path(&handle),
                _handle: handle,
            })
        }
        #[cfg(not(target_os = "linux"))]
        {
            let path = root.join(relative);
            ordinary(&path).map_err(|_| Error::conflict("目标目录已经变化，请重新选择"))?;
            if !fs::metadata(&path).map_err(unavailable)?.is_dir() {
                return Err(Error::bad("请选择普通目录"));
            }
            Ok(Self { path })
        }
    }
    pub fn child(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }
    pub fn free(&self, name: &str) -> Result<bool> {
        absent(&self.path.join(name))
    }
    pub fn publish(&self, source: &Path, name: &str) -> Result<()> {
        ordinary(source)?;
        let mut file = tempfile::TempPath::try_from_path(source)?;
        file.disable_cleanup(true);
        file.persist_noclobber(self.path.join(name)).map_err(|e| {
            if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                Error::conflict("目标已被占用，上传暂存仍保留")
            } else {
                e.error.into()
            }
        })
    }
}
fn root<'a>(db: &Connection, store: &'a Store, key: &str, kind: Kind) -> Result<&'a Path> {
    if kind == Kind::Books {
        uploader(db, key)?;
    } else {
        user(db, key)?.require_admin()?;
    }
    kind.root(store)
}

#[derive(Deserialize, Default)]
pub struct Browse {
    #[serde(default)]
    folder: String,
    #[serde(default)]
    after: String,
}
pub async fn browse(
    State(store): State<Store>,
    ApiPath(kind): ApiPath<Kind>,
    h: HeaderMap,
    Query(query): Query<Browse>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let paths = store.clone();
    store
        .work(move |db| {
            let dir = directory(root(db, &paths, &key, kind)?, kind, &query.folder)?;
            let mut names = BTreeSet::new();
            for entry in fs::read_dir(&dir.path)? {
                let entry = entry?;
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                let inbox =
                    kind.audio() && query.folder.is_empty() && name == crate::audio_upload::INBOX;
                if name > query.after
                    && (inbox || portable_name(&name).is_ok())
                    && entry.file_type()?.is_dir()
                {
                    names.insert(name);
                    if names.len() > 101 {
                        names.pop_last();
                    }
                }
            }
            let more = names.len() > 100;
            if more {
                names.pop_last();
            }
            Ok(Json(json!({"children":names,"more":more})))
        })
        .await
}

#[derive(Deserialize)]
pub struct Create {
    folder: String,
    name: String,
}
pub async fn create(
    State(store): State<Store>,
    ApiPath(kind): ApiPath<Kind>,
    h: HeaderMap,
    Json(req): Json<Create>,
) -> Result<Json<Value>> {
    let key = session(&h)?;
    let paths = store.clone();
    store
        .work(move |db| {
            user(db, &key)?.require_admin()?;
            let dir = directory(root(db, &paths, &key, kind)?, kind, &req.folder)?;
            portable_name(&req.name)?;
            let path = relative(&req.folder, &req.name);
            if kind.audio() && path.starts_with(".family-inbox/") {
                validate(&path[".family-inbox/".len()..])?;
            } else {
                validate(&path)?;
            }
            fs::create_dir(dir.path.join(&req.name)).map_err(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    Error::conflict("已存在同名文件或目录")
                } else {
                    e.into()
                }
            })?;
            Ok(Json(json!({"folder":path})))
        })
        .await
}
