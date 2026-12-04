use crate::{
    auth::{digest, session, token, user},
    db::{Error, Result, Store},
    video_recognition::{Detected, Group, Sidecars, recognize},
    video_rules::{self, Draft, Mode, Rules},
    video_scan::{Scanned, mime, modified_ns},
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    fs,
    path::{Path, PathBuf},
};

const LIMIT: usize = 500;

#[derive(Serialize, Clone)]
struct Details {
    title: String,
    year: Option<u16>,
    edition: Option<String>,
    order: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    fields_before: Details,
    fields_after: Details,
    file_note: Option<String>,
    id: String,
    path: String,
    before: Option<Group>,
    after: Option<Group>,
    reason: String,
    evidence: Option<String>,
    eligible: bool,
    suggested: bool,
    #[serde(skip)]
    detection: Option<Detected>,
}

struct Plan {
    entries: Vec<Entry>,
    fingerprint: String,
}

fn sidecars(root: &Path, paths: &[Scanned]) -> Result<Sidecars> {
    let mut parents = BTreeSet::new();
    for file in paths {
        for parent in Path::new(&file.path)
            .parent()
            .into_iter()
            .flat_map(Path::ancestors)
            .take(65)
        {
            parents.insert(parent.to_path_buf());
        }
    }
    let mut files = Sidecars::default();
    for parent in parents {
        let relative = parent.to_string_lossy().replace('\\', "/");
        let Ok(dir) = video_rules::directory(root, &relative) else {
            continue;
        };
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let path = PathBuf::from(entry.file_name());
            if path
                .extension()
                .and_then(|v| v.to_str())
                .is_some_and(|s| s.eq_ignore_ascii_case("nfo"))
                && entry.file_type()?.is_file()
            {
                files.add(parent.join(path));
            }
        }
    }
    Ok(files)
}

fn build(db: &Connection, root: &Path, draft: &Draft, mut rules: Rules) -> Result<Plan> {
    draft.overlay(&mut rules);
    let mut stmt=db.prepare("SELECT f.path,v.id,v.size,f.mtime_ns,COALESCE(m.revision,0),
        (SELECT count(*) FROM video_files copy WHERE copy.video=v.id),
        (m.title IS NOT NULL OR m.year IS NOT NULL OR COALESCE(m.genre,'')<>'' OR COALESCE(m.synopsis,'')<>''),
        c.title,c.year,c.edition,c.sort_order,v.title,m.title,m.year
        FROM video_files f JOIN videos v ON f.video=v.id JOIN video_catalog c ON c.id=v.id LEFT JOIN video_metadata m ON m.video=v.id
        WHERE ?1='' OR substr(f.path,1,length(?1)+1)=?1||'/' ORDER BY f.path LIMIT 501")?;
    let mut rows = stmt.query([&draft.folder])?;
    let mut files = Vec::new();
    let mut flags = Vec::new();
    while let Some(row) = rows.next()? {
        if files.len() == LIMIT {
            return Err(Error::bad(
                "该目录超过 500 个文件，请进入子目录预览；仍可单独保存目录规则",
            ));
        }
        let path: String = row.get(0)?;
        let name = Path::new(&path);
        files.push(Scanned {
            title: name
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_owned(),
            mime: mime(name).ok_or_else(|| Error::bad("视频索引格式已变化，请重扫"))?,
            path,
            id: row.get(1)?,
            size: row.get(2)?,
            stamp: row.get(3)?,
        });
        flags.push((
            row.get::<_, i64>(4)?,
            row.get::<_, i64>(5)?,
            row.get::<_, bool>(6)?,
            Details {
                title: row.get(7)?,
                year: row.get(8)?,
                edition: row.get(9)?,
                order: row.get(10)?,
            },
            row.get::<_, String>(11)?,
            row.get::<_, Option<String>>(12)?,
            row.get::<_, Option<u16>>(13)?,
        ));
    }
    let mut nfos = sidecars(root, &files)?;
    let mut entries = Vec::new();
    let mut witness = Vec::new();
    let mut counts = HashMap::new();
    let mut slots=db.prepare("SELECT count(*),MAX(m.title IS NOT NULL OR m.year IS NOT NULL OR COALESCE(m.genre,'')<>'' OR COALESCE(m.synopsis,'')<>'')
        FROM video_recognition r LEFT JOIN video_metadata m ON m.video=r.video WHERE r.series_key=? AND r.season=? AND r.episode=? AND r.season_name IS ? AND r.video<>?
        AND EXISTS(SELECT 1 FROM video_files f WHERE f.video=r.video)")?;
    for (file, (revision, copies, curated, fields_before, original, manual_title, manual_year)) in
        files.iter().zip(flags)
    {
        let before = Group::read(db, &file.id)?;
        let parent = Path::new(&file.path).parent().unwrap_or(Path::new(""));
        let policy = video_rules::policy(&rules, parent);
        let mut reason = String::new();
        let mut blocked = false;
        let ignored = policy.as_ref().is_some_and(|p| p.mode == Mode::Ignore);
        let detection = if ignored {
            reason = "忽略目录保留已有归属".into();
            None
        } else {
            let candidate = (|| {
                let dir =
                    video_rules::directory(root, &parent.to_string_lossy().replace('\\', "/"))?;
                let leaf = Path::new(&file.path)
                    .file_name()
                    .ok_or_else(|| Error::bad("无效的索引文件名"))?;
                let meta = fs::symlink_metadata(dir.join(leaf))
                    .map_err(|_| Error::bad("文件已移动，请先重扫"))?;
                if !meta.is_file()
                    || meta.len() != file.size as u64
                    || modified_ns(&meta)? != file.stamp
                {
                    return Err(Error::bad("原文件发生变化，请先重扫"));
                }
                recognize(root, file, &mut nfos, policy.as_ref())
            })();
            match candidate {
                Ok(value) => Some(value),
                Err(e) => {
                    blocked = true;
                    reason = e.1;
                    None
                }
            }
        };
        let after = detection.as_ref().and_then(Detected::group);
        let previous = crate::video_filename::Fields::read(db, &file.id)?;
        let changed = detection
            .as_ref()
            .is_some_and(|d| before != after || previous != d.filename);
        let fields_after = detection
            .as_ref()
            .filter(|_| changed)
            .map(|d| Details {
                title: manual_title
                    .or_else(|| d.filename.title.clone())
                    .or_else(|| d.title.clone())
                    .or_else(|| d.filename.cleaned.clone())
                    .unwrap_or(original),
                year: manual_year.or(d.filename.year).or(d.year),
                edition: d.filename.edition.clone(),
                order: d.filename.order,
            })
            .unwrap_or_else(|| fields_before.clone());
        let mut suggest = changed && !detection.as_ref().is_some_and(|d| d.review_filename);
        if changed {
            if copies > 1 || curated {
                blocked = true;
                reason = "保留共享文件或人工资料".into();
            }
            if let Some(g) = &before {
                let siblings: i64 = slots.query_row(
                    params![g.id, g.season, g.episode, g.season_name, file.id],
                    |r| r.get(0),
                )?;
                if siblings > 0 {
                    blocked = true;
                    reason = "保留已有的同集多版本".into();
                }
            }
            if let Some(g) = &after {
                let (others, protected): (i64, Option<bool>) = slots.query_row(
                    params![g.id, g.season, g.episode, g.season_name, file.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                if protected == Some(true) {
                    blocked = true;
                    reason = "目标集有人工资料".into();
                } else if others > 0 && !blocked {
                    suggest = false;
                    reason = "目标集已有文件，请核对版本".into();
                }
                *counts
                    .entry((g.id.clone(), g.season, g.season_name.clone(), g.episode))
                    .or_insert(0usize) += 1;
            } else if (before.is_some()
                || policy
                    .as_ref()
                    .is_some_and(|p| matches!(p.mode, Mode::Season | Mode::Series)))
                && !policy.as_ref().is_some_and(|p| p.mode == Mode::Movie)
                && !blocked
            {
                suggest = false;
                reason = "没有识别到可靠季集，请核对".into();
            }
        } else if reason.is_empty() {
            reason = if after.is_none()
                && policy
                    .as_ref()
                    .is_some_and(|p| matches!(p.mode, Mode::Series | Mode::Season))
            {
                "未识别到可靠集号，保留独立文件".into()
            } else {
                "识别结果相同".into()
            };
        }
        witness.push(json!([
            file.id,
            file.path,
            file.stamp,
            file.size,
            revision,
            copies,
            curated,
            previous,
            digest(&serde_json::to_vec(&detection).map_err(Error::internal)?)
        ]));
        entries.push(Entry {
            id: file.id.clone(),
            path: file.path.clone(),
            before: before.clone(),
            after: if detection.is_none() { before } else { after },
            eligible: changed && !blocked,
            suggested: suggest && !blocked,
            reason,
            fields_before,
            fields_after,
            file_note: detection.as_ref().and_then(|d| d.file_note.clone()),
            evidence: detection.as_ref().and_then(|d| d.evidence.clone()),
            detection,
        });
    }
    for entry in &mut entries {
        if entry.eligible
            && entry.after.as_ref().is_some_and(|g| {
                counts
                    .get(&(g.id.clone(), g.season, g.season_name.clone(), g.episode))
                    .copied()
                    .unwrap_or(0)
                    > 1
            })
        {
            entry.suggested = false;
            entry.reason = "多份文件将归到同一集，请核对版本".into();
        }
    }
    let fingerprint =
        digest(&serde_json::to_vec(&(draft, &entries, witness)).map_err(Error::internal)?);
    Ok(Plan {
        entries,
        fingerprint,
    })
}

pub async fn preview(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(mut draft): Json<Draft>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let root = store.videos.clone();
    let gate = store.video_catalog.clone();
    store
        .work(move |db| {
            user(db, &key)?.require_admin()?;
            let _permit = gate
                .try_acquire_owned()
                .map_err(|_| Error::conflict("视频目录正在使用，请稍后重试"))?;
            let rules = video_rules::read(db)?;
            draft.check(&root, &rules)?;
            let plan = build(db, &root, &draft, rules)?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            user(&tx, &key)?.require_admin()?;
            let id = token();
            tx.execute(
                "DELETE FROM video_rule_previews WHERE session=? OR expires<=unixepoch()",
                [&key],
            )?;
            tx.execute(
                "INSERT INTO video_rule_previews(token,session,expires,draft,fingerprint) VALUES(?,?,unixepoch()+900,?,?)",
                params![
                    id,
                    key,
                    serde_json::to_string(&draft).map_err(Error::internal)?,
                    plan.fingerprint
                ],
            )?;
            tx.commit()?;
            Ok(Json(json!({"token":id,"items":plan.entries})))
        })
        .await
}

#[derive(Deserialize)]
pub struct Apply {
    token: String,
    selected: Vec<String>,
}

fn metadata_generation(db: &Connection) -> Result<i64> {
    Ok(db.query_row(
        "SELECT COALESCE(SUM(revision),0) FROM video_metadata",
        [],
        |row| row.get(0),
    )?)
}

fn apply_selected(
    db: &mut Connection,
    root: &Path,
    key: &str,
    input: Apply,
) -> Result<Json<Value>> {
    let mut selected: BTreeSet<_> = input.selected.iter().cloned().collect();
    if selected.len() != input.selected.len() || selected.len() > LIMIT {
        return Err(Error::bad("所选文件无效"));
    }
    let selection = digest(&serde_json::to_vec(&selected).map_err(Error::internal)?);
    let receipt = json!({"saved":true,"applied":selected.len()});
    let (raw, fingerprint, completed): (String, String, Option<String>) = db
        .query_row(
            "SELECT draft,fingerprint,selection FROM video_rule_previews
         WHERE token=? AND session=? AND expires>unixepoch()",
            params![input.token, key],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| Error::conflict("预览已失效，请重新预览"))?;
    if let Some(previous) = completed {
        if previous == selection {
            return Ok(Json(receipt));
        }
        return Err(Error::conflict("这次预览已确认，请重新预览"));
    }

    // The catalog permit serializes rules, scans, uploads and confirmations.
    // Curation can proceed independently while the files and NFO are read.
    let generation = metadata_generation(db)?;
    let mut draft: Draft = serde_json::from_str(&raw).map_err(Error::internal)?;
    let rules = video_rules::read(db)?;
    draft.check(root, &rules)?;
    let plan = build(db, root, &draft, rules)?;
    if fingerprint != plan.fingerprint {
        return Err(Error::conflict("文件、资料或归属已变化，请重新预览"));
    }

    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    user(&tx, key)?.require_admin()?;
    if metadata_generation(&tx)? != generation {
        return Err(Error::conflict("核对期间有人保存了影片资料，请重新预览"));
    }
    let valid = tx.execute("UPDATE video_rule_previews SET selection=? WHERE token=? AND session=? AND selection IS NULL AND expires>unixepoch()",
        params![selection,input.token,key])?;
    if valid != 1 {
        return Err(Error::conflict("预览已失效，请重新预览"));
    }
    for entry in plan.entries {
        if !selected.remove(&entry.id) {
            continue;
        }
        if !entry.eligible {
            return Err(Error::bad("所选文件受保护或没有识别变更"));
        }
        let detection = entry
            .detection
            .ok_or_else(|| Error::bad("无法应用识别结果"))?;
        detection.index(&tx, &entry.id, true)?;
        tx.execute(
            "DELETE FROM video_first_recognition WHERE video=?",
            [entry.id],
        )?;
    }
    if !selected.is_empty() {
        return Err(Error::bad("所选文件不属于这次预览"));
    }
    draft.write(&tx)?;
    tx.commit()?;
    Ok(Json(receipt))
}

pub async fn apply(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(input): Json<Apply>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let root = store.videos.clone();
    let gate = store.video_catalog.clone();
    store
        .work(move |db| {
            user(db, &key)?.require_admin()?;
            let _permit = gate
                .try_acquire_owned()
                .map_err(|_| Error::conflict("视频目录正在使用，请稍后重试"))?;
            apply_selected(db, &root, &key, input)
        })
        .await
}
