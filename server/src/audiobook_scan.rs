use crate::{
    auth::{session, token, user},
    db::{Error, Result, Store},
    video_scan::{Scanned, inspect},
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::{Connection, TransactionBehavior, params};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};
use walkdir::WalkDir;

pub(crate) fn mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mp3" => Some("audio/mpeg"),
        "m4a" | "m4b" => Some("audio/mp4"),
        "wav" => Some("audio/wav"),
        "flac" => Some("audio/flac"),
        "ogg" | "oga" | "opus" => Some("audio/ogg"),
        _ => None,
    }
}

struct Previous {
    book: String,
    folder: String,
    chapter: String,
    path: String,
    logical: String,
    digest: String,
    pinned: bool,
}
type History = HashMap<String, Vec<Previous>>;
struct Placement {
    digest: String,
    fingerprint: Option<String>,
    original_path: String,
}

fn placements(db: &Connection, music: bool) -> Result<HashMap<String, Vec<Placement>>> {
    let mut result = HashMap::<String, Vec<Placement>>::new();
    let mut q=db.prepare("SELECT c.path,c.digest,json_extract(t.tags,'$.fingerprint'),p.logical FROM audio_managed_paths p JOIN audio_chapters c ON c.id=p.chapter LEFT JOIN music_tags t ON t.chapter=c.id LEFT JOIN audio_pair_decisions d ON d.chapter=c.id WHERE c.is_music=? AND coalesce(d.chosen,1) ORDER BY d.revision DESC,c.available DESC,c.id")?;
    let rows = q.query_map([music], |r| {
        Ok((
            r.get::<_, String>(0)?,
            Placement {
                digest: r.get(1)?,
                fingerprint: r.get(2)?,
                original_path: r.get(3)?,
            },
        ))
    })?;
    for row in rows {
        let (path, placement) = row?;
        result.entry(path).or_default().push(placement);
    }
    Ok(result)
}

struct Entry {
    logical: String,
    file: Scanned,
    music: Option<crate::music::Tags>,
}

impl Entry {
    fn identity(&self) -> &String {
        self.music
            .as_ref()
            .map_or(&self.file.id, |m| &m.fingerprint)
    }
    fn order(&self) -> (u32, u32) {
        self.music.as_ref().map_or((0, 0), |m| {
            (m.disc.max(1), if m.track == 0 { u32::MAX } else { m.track })
        })
    }
}
type Catalog = BTreeMap<String, Vec<Entry>>;

fn history(db: &Connection, music: bool) -> Result<History> {
    let mut old = History::new();
    let mut q = db.prepare("SELECT coalesce(json_extract(t.tags,'$.fingerprint'),c.digest),c.book,b.folder,c.id,c.path,coalesce(p.logical,c.path),c.digest,coalesce(d.chosen,0) FROM audio_chapters c JOIN audio_books b ON b.id=c.book LEFT JOIN music_tags t ON t.chapter=c.id LEFT JOIN audio_managed_paths p ON p.chapter=c.id LEFT JOIN audio_pair_decisions d ON d.chapter=c.id
        WHERE c.is_music=?1 AND coalesce(d.chosen,1) AND c.id NOT IN
        (SELECT item FROM original_jobs WHERE kind=CASE WHEN ?1 THEN 'music' ELSE 'audiobooks' END AND state='trashed')
        ORDER BY d.revision DESC,c.available DESC,(p.chapter IS NOT NULL) DESC,c.id")?;
    for row in q.query_map([music], |r| {
        Ok((
            r.get(0)?,
            Previous {
                book: r.get(1)?,
                folder: r.get(2)?,
                chapter: r.get(3)?,
                path: r.get(4)?,
                logical: r.get(5)?,
                digest: r.get(6)?,
                pinned: r.get(7)?,
            },
        ))
    })? {
        let (hash, chapter) = row?;
        old.entry(hash).or_default().push(chapter);
    }
    Ok(old)
}

// Same-directory matches take precedence over folders that only share content.
// An ambiguous move or split cannot silently attach another book's listening history.
fn book_ids(catalog: &Catalog, old: &History) -> HashMap<String, String> {
    let mut assigned = HashMap::new();
    let mut proposals: HashMap<&str, Vec<&str>> = HashMap::new();
    for (folder, tracks) in catalog {
        let mut scores: HashMap<&str, (bool, usize)> = HashMap::new();
        for hash in tracks.iter().map(Entry::identity).collect::<HashSet<_>>() {
            let mut counted = HashSet::new();
            for prior in old.get(hash).into_iter().flatten() {
                let score = scores.entry(&prior.book).or_default();
                score.0 |= prior.folder == *folder;
                if counted.insert(&prior.book) {
                    score.1 += 1;
                }
            }
        }
        let Some(best) = scores.values().max().copied() else {
            continue;
        };
        let mut winners = scores
            .iter()
            .filter(|(_, s)| **s == best)
            .map(|(&id, _)| id);
        if let Some(id) = winners.next()
            && winners.next().is_none()
        {
            if best.0 {
                assigned.insert(folder.clone(), id.to_owned());
            } else {
                proposals.entry(id).or_default().push(folder);
            }
        }
    }
    let reserved: HashSet<_> = assigned.values().cloned().collect();
    for (id, folders) in proposals {
        if folders.len() == 1 && !reserved.contains(id) {
            assigned.insert(folders[0].to_owned(), id.to_owned());
        }
    }
    assigned
}

// Moving just one chapter into a different collection must keep its original
// player and listening history. Preserve whole-album renames that already
// resolve unambiguously. Never infer a move from equal names or duplicate audio.
fn retain_moved_tracks(db: &Connection, catalog: Catalog, old: &History) -> Result<Catalog> {
    let predicted = book_ids(&catalog, old);
    let mut counts = HashMap::new();
    for item in catalog.values().flatten() {
        *counts.entry(item.identity().clone()).or_insert(0usize) += 1;
    }
    let mut result = Catalog::new();
    for (folder, items) in catalog {
        for mut item in items {
            let mut destination = &folder;
            if let Some([prior]) = old.get(item.identity()).map(Vec::as_slice)
                && counts[item.identity()] == 1
                && prior.digest == item.file.id
                && prior.path != item.file.path
                && predicted.get(&folder) != Some(&prior.book)
            {
                destination = &prior.folder;
                item.logical.clone_from(&prior.logical);
                db.execute(
                    "INSERT OR IGNORE INTO audio_managed_paths(chapter,logical) VALUES(?,?)",
                    params![prior.chapter, prior.logical],
                )?;
            }
            result.entry(destination.clone()).or_default().push(item);
        }
    }
    Ok(result)
}

// Use the logical path only for ordering. Paths, fingerprints and saved chapter
// IDs must not change when a library is scanned again.
fn chapter_sort_path(path: &str) -> Cow<'_, str> {
    static PART: std::sync::LazyLock<regex_lite::Regex> = std::sync::LazyLock::new(|| {
        regex_lite::Regex::new(
            r"第\s*([0-9０-９零〇一二两兩三四五六七八九十百千]+)\s*([部季卷篇章回集话話节節])",
        )
        .unwrap()
    });
    PART.replace_all(path, |m: &regex_lite::Captures<'_>| {
        let digits: String = m[1]
            .chars()
            .map(|c| match c {
                '０'..='９' => (b'0' + (c as u32 - '０' as u32) as u8) as char,
                '兩' => '两',
                _ => c,
            })
            .collect();
        match crate::episode_names::number(&digits) {
            Some(n) => format!("第{n}{}", &m[2]),
            None => m[0].to_owned(),
        }
    })
}

fn publish(db: &mut Connection, catalog: Catalog, music: bool, key: &str) -> Result<usize> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    user(&tx, key)?.require_admin()?;
    crate::db::desktop_volume()?;
    let old = history(&tx, music)?;
    let catalog = retain_moved_tracks(&tx, catalog, &old)?;
    let mut books = book_ids(&catalog, &old);
    // An inferred match in another collection cannot take an explicitly selected ID.
    let mut pinned = HashMap::new();
    let mut reserved = HashSet::new();
    for track in catalog.values().flatten() {
        if let Some(prior) = old.get(track.identity()).and_then(|rows| {
            rows.iter()
                .find(|p| p.pinned && p.path == track.file.path && p.digest == track.file.id)
        }) {
            pinned.insert(track.file.path.clone(), prior);
            reserved.insert(&prior.chapter);
        }
    }
    tx.execute(
        "UPDATE audio_chapters SET available=0 WHERE available=1 AND is_music=?",
        [music],
    )?;
    let mut total = 0;
    for (folder, tracks) in catalog {
        let book = books.remove(&folder).unwrap_or_else(token);
        let title = if let Some(tags) = &tracks[0].music {
            tags.album_title(&tracks[0].logical).to_owned()
        } else if folder == tracks[0].logical {
            tracks[0].file.title.clone()
        } else {
            folder.clone()
        };
        tx.execute("INSERT INTO audio_books VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET folder=excluded.folder,title=excluded.title",params![book,folder,title])?;
        if let Some(tags) = &tracks[0].music {
            let artist = if !tags.album_artist.is_empty() {
                tags.album_artist.as_str()
            } else if tracks
                .iter()
                .filter_map(|t| t.music.as_ref())
                .all(|t| t.artist == tags.artist)
            {
                tags.artist.as_str()
            } else {
                "群星"
            };
            tx.execute("INSERT INTO music_albums VALUES(?,?) ON CONFLICT(book) DO UPDATE SET artist=excluded.artist",params![book,artist])?;
        }
        let mut ordered: Vec<_> = tracks
            .iter()
            .map(|track| {
                let key = if music {
                    Cow::Borrowed(track.logical.as_str())
                } else {
                    chapter_sort_path(&track.logical)
                };
                (track, key)
            })
            .collect();
        ordered.sort_by(|(a, x), (b, y)| {
            a.order()
                .cmp(&b.order())
                .then_with(|| crate::comic::natural(x, y))
                .then_with(|| a.logical.cmp(&b.logical))
        });
        let mut exact = HashMap::new();
        let mut repeats = HashMap::new();
        for track in &tracks {
            *repeats.entry(track.identity().clone()).or_insert(0) += 1;
            let prior = pinned.get(&track.file.path).copied().or_else(|| {
                old.get(track.identity())?
                    .iter()
                    .find(|p| p.book == book && p.path == track.file.path)
            });
            if let Some(prior) = prior {
                exact.insert(track.file.path.clone(), prior.chapter.clone());
            }
        }
        let mut taken: HashSet<_> = exact.values().cloned().collect();
        for (ordinal, (track, _)) in ordered.into_iter().enumerate() {
            let id = exact
                .remove(&track.file.path)
                .or_else(|| {
                    if repeats[track.identity()] != 1 {
                        return None;
                    }
                    let mut candidates = old.get(track.identity())?.iter().filter(|p| {
                        p.book == book
                            && !taken.contains(&p.chapter)
                            && !reserved.contains(&p.chapter)
                    });
                    let prior = candidates.next()?;
                    candidates.next().is_none().then(|| prior.chapter.clone())
                })
                .unwrap_or_else(token);
            taken.insert(id.clone());
            let file = &track.file;
            let title = track
                .music
                .as_ref()
                .map(|t| t.title.as_str())
                .filter(|t| !t.is_empty())
                .unwrap_or(&file.title);
            tx.execute("INSERT INTO audio_chapters(id,book,digest,path,title,mime,size,mtime_ns,ordinal,available,is_music)
                VALUES(?,?,?,?,?,?,?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET path=excluded.path,title=excluded.title,
                mime=excluded.mime,digest=excluded.digest,size=excluded.size,mtime_ns=excluded.mtime_ns,ordinal=excluded.ordinal,available=1",
                params![id,book,file.id,file.path,title,file.mime,file.size,file.stamp,ordinal as i64,music])?;
            if let Some(tags) = &track.music {
                tx.execute("INSERT INTO music_tags VALUES(?,?) ON CONFLICT(chapter) DO UPDATE SET tags=excluded.tags",params![id,serde_json::to_string(tags).map_err(Error::internal)?])?;
            }
            total += 1;
        }
    }
    tx.execute("UPDATE audio_uploads SET state='complete' WHERE music=?1 AND state='published'
        AND EXISTS(SELECT 1 FROM audio_chapters c WHERE c.is_music=?1 AND c.available=1 AND c.digest=audio_uploads.sha256
        AND c.path='.family-inbox/'||audio_uploads.folder||'/'||audio_uploads.name)",[music])?;
    if music {
        // A rescan can change the playable subset or its metadata without editing the list.
        tx.execute(
            "UPDATE music_lists SET revision=revision+1 WHERE id='queue'",
            [],
        )?;
    }
    tx.commit()?;
    Ok(total)
}

pub async fn scan(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    scan_library(store, session(&headers)?, false).await
}
pub async fn scan_music(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    scan_library(store, session(&headers)?, true).await
}
async fn scan_library(store: Store, key: String, music: bool) -> Result<Json<Value>> {
    let root = if music {
        store.music.clone()
    } else {
        store.audiobooks.clone()
    };
    let gate = store.audio_scan.clone();
    store
        .work(move |db| {
            user(db, &key)?.require_admin()?;
            let _permit = gate
                .try_acquire()
                .map_err(|_| Error::conflict("已有音频目录正在扫描"))?;
            let root = root.ok_or_else(|| {
                Error::bad(if music {
                    "请配置 MUSIC_DIR 挂载目录"
                } else {
                    "请配置 AUDIOBOOKS_DIR 挂载目录"
                })
            })?;
            let placements = placements(db, music)?;
            let mut catalog = Catalog::new();
            let mut errors = Vec::new();
            let mut failed = 0;
            let entries = WalkDir::new(&root)
                .follow_links(false)
                .into_iter()
                .filter_entry(|e| {
                    e.depth() == 0
                        || (e.depth() == 1 && e.file_name() == crate::audio_upload::INBOX)
                        || !e.file_name().to_string_lossy().starts_with('.')
                });
            for entry in entries {
                let entry = entry.map_err(Error::internal)?;
                if !entry.file_type().is_file() {
                    continue;
                }
                let Some(mime) = mime(entry.path()) else {
                    continue;
                };
                let relative = entry
                    .path()
                    .strip_prefix(&root)
                    .map_err(Error::internal)?
                    .to_str()
                    .ok_or_else(|| Error::bad("有声书路径需要 UTF-8 编码"))?
                    .replace(std::path::MAIN_SEPARATOR, "/");

                let result =
                    inspect(&root, entry.path(), &relative, mime, |_| Ok(())).and_then(|file| {
                        let tags = if music {
                            Some(crate::music::read_tags(db, &root, &file)?)
                        } else {
                            None
                        };
                        let logical = placements
                            .get(&relative)
                            .and_then(|list| {
                                list.iter().find(|p| {
                                    p.digest == file.id
                                        || tags.as_ref().is_some_and(|t| {
                                            p.fingerprint.as_ref() == Some(&t.fingerprint)
                                        })
                                })
                            })
                            .map(|p| p.original_path.clone())
                            .unwrap_or_else(|| relative.clone());
                        Ok(Entry {
                            file,
                            music: tags,
                            logical,
                        })
                    });
                match result {
                    Ok(track) => {
                        let logical = track
                            .logical
                            .strip_prefix(".family-inbox/")
                            .unwrap_or(&track.logical);
                        let group = track.music.as_ref().map_or_else(
                            || logical.split('/').next().unwrap_or(logical).to_owned(),
                            |t| t.group(logical),
                        );
                        catalog.entry(group).or_default().push(track);
                    }
                    Err(e) if e.0 == axum::http::StatusCode::BAD_REQUEST => {
                        failed += 1;
                        if errors.len() < 32 {
                            errors.push(json!({"path":relative,"message":e.1}));
                        }
                    }
                    Err(e) => return Err(e),
                }
            }
            let books = catalog.len();
            let chapters = publish(db, catalog, music, &key)?;
            Ok(Json(if music {
                json!({"albums":books,"tracks":chapters,"failed":failed,"errors":errors})
            } else {
                json!({"books":books,"chapters":chapters,"failed":failed,"errors":errors})
            }))
        })
        .await
}

#[test]
fn spoken_chapter_numbers_are_local_to_their_volume() {
    assert_eq!(
        chapter_sort_path("一生/第兩卷/第 十二 章 归来.wav"),
        "一生/第2卷/第12章 归来.wav"
    );
    assert_eq!(chapter_sort_path("第０２季第〇三集.m4b"), "第2季第3集.m4b");
    assert_eq!(chapter_sort_path("第一千零五回.mp3"), "第1005回.mp3");
    assert_eq!(chapter_sort_path("第999999集.wav"), "第999999集.wav");
    assert_eq!(
        chapter_sort_path("第十天/三生有幸.wav"),
        "第十天/三生有幸.wav"
    );
    let mut paths = [
        "第二卷/第一章",
        "第一卷/第十章",
        "第一卷/第３章",
        "第一卷/第二章",
    ];
    paths.sort_by(|a, b| crate::comic::natural(&chapter_sort_path(a), &chapter_sort_path(b)));
    assert_eq!(
        paths,
        [
            "第一卷/第二章",
            "第一卷/第３章",
            "第一卷/第十章",
            "第二卷/第一章"
        ]
    );
}
