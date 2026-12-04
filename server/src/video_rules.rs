use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Auto,
    Movie,
    Series,
    Season,
    Ignore,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub mode: Mode,
    pub title: Option<String>,
    pub season: Option<u16>,
    #[serde(rename = "seasonName", skip_serializing_if = "Option::is_none")]
    pub season_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filename: Option<crate::video_filename::Naming>,
}

#[derive(Clone, Serialize)]
pub struct Policy {
    pub mode: Mode,
    pub title: Option<String>,
    pub season: Option<u16>,
    #[serde(rename = "seasonName", skip_serializing_if = "Option::is_none")]
    pub season_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filename: Option<crate::video_filename::Naming>,
    pub folder: String,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    pub folder: String,
    pub version: String,
    pub rule: Option<Rule>,
}

pub type Rules = BTreeMap<String, Rule>;

pub fn read(db: &Connection) -> Result<Rules> {
    let mut stmt = db.prepare("SELECT folder,rule FROM video_directory_rules ORDER BY folder")?;
    let mut rules = Rules::new();
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (folder, rule) = row?;
        rules.insert(
            folder,
            serde_json::from_str(&rule).map_err(Error::internal)?,
        );
    }
    Ok(rules)
}
pub fn version(rules: &Rules) -> Result<String> {
    Ok(digest(&serde_json::to_vec(rules).map_err(Error::internal)?))
}

pub fn policy(rules: &Rules, dir: &Path) -> Option<Policy> {
    let ancestors: Vec<_> = dir.ancestors().collect();
    let mut policy: Option<Policy> = None;
    for path in ancestors.into_iter().rev() {
        let key = path.to_string_lossy().replace('\\', "/");
        let Some(rule) = rules.get(&key) else {
            continue;
        };
        let parent = policy
            .as_ref()
            .filter(|p| matches!(p.mode, Mode::Series | Mode::Season));
        let family = if rule.mode == Mode::Season {
            parent
        } else {
            None
        };
        let folder = if let Some(group) = family {
            group.folder.clone()
        } else if rule.mode == Mode::Season {
            path.parent()
                .unwrap_or(path)
                .to_string_lossy()
                .replace('\\', "/")
        } else {
            key
        };
        policy = Some(Policy {
            mode: rule.mode,
            season: rule.season,
            season_name: rule.season_name.clone(),
            filename: rule.filename.clone(),
            title: rule
                .title
                .clone()
                .or_else(|| family.and_then(|p| p.title.clone())),
            folder,
        });
    }
    policy
}

pub fn directory(root: &Path, folder: &str) -> Result<PathBuf> {
    if folder.len() > 2048
        || folder.contains(['\\', ':'])
        || folder.chars().any(char::is_control)
        || (!folder.is_empty()
            && folder
                .split('/')
                .any(|s| s.is_empty() || s.starts_with('.')))
    {
        return Err(Error::bad("请选择视频目录内可见的文件夹"));
    }
    let mut dest = root.to_path_buf();
    if !folder.is_empty() {
        for component in folder.split('/') {
            dest.push(component);
            let info = fs::symlink_metadata(&dest)
                .map_err(|_| Error::bad("目录已变化，请重新打开文件夹"))?;
            if !info.is_dir() || info.file_type().is_symlink() {
                return Err(Error::bad("该位置不是可扫描的普通目录"));
            }
        }
    }
    let actual = dest.canonicalize()?;
    if !actual.starts_with(root) {
        return Err(Error::bad("文件夹不在视频目录内"));
    }
    Ok(actual)
}

impl Draft {
    pub fn check(&mut self, root: &Path, rules: &Rules) -> Result<()> {
        directory(root, &self.folder)?;
        if self.version != version(rules)? {
            return Err(Error::conflict("目录规则已更新，请重新打开文件夹"));
        }
        if let Some(rule) = &mut self.rule {
            rule.title = rule
                .title
                .take()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty());
            rule.season_name = rule
                .season_name
                .take()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty());
            if let Some(name) = &rule.season_name {
                if rule.season.is_some()
                    || name.chars().count() > 80
                    || name.chars().any(char::is_control)
                {
                    return Err(Error::bad("请填写一个季号或不超过 80 字的分组名称"));
                }
                // Keep numeric aliases in the same slot as older clients and existing files.
                if name.bytes().all(|b| b.is_ascii_digit()) {
                    rule.season = Some(
                        name.parse()
                            .map_err(|_| Error::bad("季号须在 0 至 999 之间"))?,
                    );
                    rule.season_name = None;
                } else if let Some(n) = crate::episode_names::season_folder(name)
                    .or_else(|| name.strip_prefix("第 ")?.strip_suffix(" 季")?.parse().ok())
                {
                    rule.season = Some(n);
                    rule.season_name = None;
                }
            }
            if let Some(naming) = &mut rule.filename {
                naming.check()?;
                if *naming == Default::default() {
                    rule.filename = None;
                } else if rule.mode == Mode::Ignore {
                    return Err(Error::bad("忽略目录不使用文件名规则"));
                }
            }
            let has_season = rule.season.is_some() || rule.season_name.is_some();
            if rule
                .title
                .as_ref()
                .is_some_and(|t| t.chars().count() > 240 || t.chars().any(char::is_control))
                || rule.season.is_some_and(|n| n > 999)
                || (rule.mode == Mode::Season && !has_season)
                || (rule.mode == Mode::Series && rule.title.is_none())
                || (!matches!(rule.mode, Mode::Season | Mode::Series)
                    && (has_season || rule.title.is_some()))
            {
                return Err(Error::bad(
                    "请核对剧名和分组，指定季目录需要 0 至 999 的季号或分组名称",
                ));
            }
        }
        Ok(())
    }
    pub fn overlay(&self, rules: &mut Rules) {
        if let Some(rule) = &self.rule {
            rules.insert(self.folder.clone(), rule.clone());
        } else {
            rules.remove(&self.folder);
        }
    }
    pub fn write(&self, db: &Connection) -> Result<()> {
        if let Some(rule) = &self.rule {
            db.execute("INSERT INTO video_directory_rules(folder,rule) VALUES(?,?) ON CONFLICT(folder) DO UPDATE SET rule=excluded.rule",
                params![self.folder,serde_json::to_string(rule).map_err(Error::internal)?])?;
        } else {
            db.execute(
                "DELETE FROM video_directory_rules WHERE folder=?",
                [&self.folder],
            )?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
pub struct Folder {
    #[serde(default)]
    folder: String,
}

pub async fn browse(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(q): Query<Folder>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let root = store.videos.clone();
    store
        .work(move |db| {
            user(db, &key)?.require_admin()?;
            let path = directory(&root, &q.folder)?;
            let rules = read(db)?;
            let mut children = Vec::new();
            for entry in fs::read_dir(path)? {
                let entry = entry?;
                if !entry.file_type()?.is_dir() {
                    continue;
                }
                let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                    continue;
                };
                if !name.starts_with('.')
                    && !name.contains(['\\', ':'])
                    && !name.chars().any(char::is_control)
                {
                    children.push(name);
                }
            }
            children.sort();
            Ok(Json(
                json!({"folder":q.folder,"children":children,"version":version(&rules)?,
            "rule":rules.get(&q.folder),"effective":policy(&rules,Path::new(&q.folder))}),
            ))
        })
        .await
}

pub async fn save(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(mut draft): Json<Draft>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let root = store.videos.clone();
    let catalog = store.video_catalog.clone();
    store
        .work(move |db| {
            user(db, &key)?.require_admin()?;
            let _permit = catalog
                .try_acquire_owned()
                .map_err(|_| Error::conflict("视频目录正在使用，请稍后重试"))?;
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            let rules = read(&tx)?;
            draft.check(&root, &rules)?;
            draft.write(&tx)?;
            tx.commit()?;
            Ok(Json(json!({"saved":true})))
        })
        .await
}
