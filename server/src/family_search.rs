use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
    metadata,
};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};

const PAGE: u32 = 12;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Books,
    Comics,
    Videos,
    Music,
    Audiobooks,
    Nas,
    Nasworks,
}

#[derive(Deserialize)]
pub struct Search {
    q: String,
    kind: Option<Kind>,
    #[serde(default)]
    offset: u32,
    #[serde(default, rename = "withNas")]
    with_nas: bool,
    #[serde(default, rename = "withComics")]
    with_comics: bool,
    #[serde(default, rename = "withNasWorks")]
    with_nas_works: bool,
}

// Each arm returns one visible, actionable catalog item. Only the matching groups
// are paged. Private acquisitions go through the same access view as the reader.
const BOOKS: &str = "
SELECT b.id,b.title,'book' AS type,coalesce(json_extract(b.fields,'$.author'),'') AS detail,
       b.format AS format,NULL AS parent,
       b.title||' '||coalesce(json_extract(b.fields,'$.author'),'')||' '||
       coalesce(json_extract(b.fields,'$.series'),'')||' '||coalesce(json_extract(b.fields,'$.publisher'),'')||' '||
       coalesce((SELECT group_concat(value,' ') FROM json_each(b.fields,'$.tags')),'') AS keywords,
       0 AS secondary
FROM catalog b WHERE b.id IN (SELECT book FROM book_access WHERE owner IN(0,?1))";

const NAS: &str = concat!("
SELECT id,coalesce(item_title,name) AS title,'nasfile' AS type,
       CASE WHEN item_title IS NULL THEN library_name ELSE library_name||' · '||name END AS detail,
       mime AS format,library AS parent, filepath||' '||coalesce(item_title,'')||' '||coalesce(work_title,'')||
       CASE WHEN episode IS NULL THEN '' ELSE printf(' S%02dE%02d 第%d季 第%d集',season,episode,season,episode) END AS keywords,0 AS secondary
FROM (SELECT f.id,f.name,f.mime,l.id AS library,l.name AS library_name,
      l.name||' '||substr(f.path,length(rtrim(l.root,'/'))+2) AS filepath,w.title AS work_title,i.season,i.episode,
      (",include_str!("nas_item_title.sql"),") AS item_title
      FROM nas_files f JOIN nas_libraries l ON f.library=l.id
      LEFT JOIN nas_work_items i ON i.file=f.id LEFT JOIN nas_works w ON w.id=i.work
      WHERE f.available AND l.enabled AND (l.shared OR EXISTS(SELECT 1 FROM users WHERE id=?1 AND admin)
        OR EXISTS(SELECT 1 FROM nas_members m WHERE m.library=l.id AND m.user_id=?1)))");

const NAS_WORKS: &str = "
SELECT w.id,w.title,'naswork' AS type,l.name AS detail,coalesce(w.audio_kind,w.kind) AS format,l.id AS parent,
       l.name||' '||w.title||' '||w.folder AS keywords,0 AS secondary
FROM nas_works w JOIN nas_libraries l ON l.id=w.library WHERE l.enabled
AND EXISTS(SELECT 1 FROM nas_work_items i WHERE i.work=w.id)
AND (l.shared OR EXISTS(SELECT 1 FROM users WHERE id=?1 AND admin)
     OR EXISTS(SELECT 1 FROM nas_members m WHERE m.library=l.id AND m.user_id=?1))";

const MUSIC: &str = "
SELECT b.id,b.title,'album' AS type,a.artist AS detail,'' AS format,NULL AS parent,
       b.title||' '||a.artist AS keywords,0 AS secondary
FROM music_albums a JOIN audio_books b ON b.id=a.book
WHERE EXISTS(SELECT 1 FROM audio_chapters c WHERE c.book=b.id AND c.available=1)
UNION ALL
SELECT c.id,c.title,'track',trim(c.artist||' · '||c.album)||coalesce(' · '||k.label,''),'',c.book,
       c.title||' '||c.album||' '||b.title||' '||a.artist||' '||c.artist||' '||c.date||' '||coalesce(k.label,''),1
FROM audio_display c JOIN music_albums a ON a.book=c.book JOIN audio_books b ON b.id=c.book
JOIN audio_chapters file ON file.id=c.id
LEFT JOIN media_class_labels k ON k.kind='music' AND k.item=file.id AND k.digest=file.digest
WHERE c.is_music=1 AND c.available=1";

const AUDIOBOOKS: &str = "
SELECT b.id,b.title,'audiobook' AS type,'' AS detail,'' AS format,NULL AS parent,b.title AS keywords,0 AS secondary
FROM audio_books b WHERE EXISTS(SELECT 1 FROM audio_chapters c WHERE c.book=b.id AND c.is_music=0 AND c.available=1)
UNION ALL
SELECT c.id,c.title,'chapter',b.title||coalesce(' · '||k.label,''),'',b.id,c.title||' '||b.title||' '||coalesce(k.label,''),1
FROM audio_chapters c JOIN audio_books b ON b.id=c.book LEFT JOIN media_class_labels k ON k.kind='audiobooks' AND k.item=c.id AND k.digest=c.digest WHERE c.is_music=0 AND c.available=1";

// A series-name search opens the most recently watched available episode (otherwise the first).
// More specific queries list individual matching episodes with their season and episode number.
const VIDEO_CTE: &str = "WITH live AS (
 SELECT v.*,p.position_ms,p.duration_ms,coalesce(h.sequence,0) AS watched,
        CASE WHEN v.group_id IS NOT NULL THEN coalesce(nullif(v.label,''),nullif(v.edition,''),v.title)
             WHEN v.series_key IS NOT NULL THEN coalesce(v.season_name,CASE WHEN v.season=0 THEN '特别篇' ELSE '第 '||v.season||' 季' END)||' 第 '||v.episode||' 集'
             ELSE v.edition END AS caption,
        CASE WHEN v.group_id IS NOT NULL THEN 'film/'||v.group_id ELSE 'series/'||v.series_key END AS family,
        coalesce(v.group_title,v.series) AS family_title
 FROM video_editions v LEFT JOIN video_progress p ON p.video=v.id AND p.user_id=?1
 LEFT JOIN watch_history h ON h.video=v.id AND h.user_id=?1
 WHERE EXISTS(SELECT 1 FROM video_files f WHERE f.video=v.id)
 AND NOT EXISTS(SELECT 1 FROM archived_media a WHERE a.kind='videos' AND a.item=v.id)
), matches AS (
 SELECT live.*, family IS NOT NULL AND NOT EXISTS(
     SELECT 1 FROM json_each(?2) term WHERE instr(lower(family_title),lower(term.value))=0
 ) AS family_match FROM live
), totals AS (
 SELECT family,count(*) AS copies,count(DISTINCT coalesce(season_name,season)) AS seasons,
        count(DISTINCT json_array(coalesce(season_name,season),episode)) AS episodes
 FROM matches WHERE family_match GROUP BY family
), grouped AS (
 SELECT matches.*, row_number() OVER(PARTITION BY family ORDER BY watched DESC,position,
        season_name IS NOT NULL,season,season_name,episode,sort_order,id) AS pick
 FROM matches WHERE family_match
)";
const VIDEOS: &str = "
SELECT v.id,v.family_title AS title,CASE WHEN v.group_id IS NULL THEN 'series' ELSE 'film' END AS type,
       CASE WHEN v.group_id IS NULL THEN printf('%d 季 · %d 集',t.seasons,t.episodes) ELSE printf('%d 个版本',t.copies) END AS detail,
       '' AS format,NULL AS parent,v.family_title AS keywords,0 AS secondary,
       v.family,1 AS whole,v.caption,v.position_ms,v.duration_ms
FROM grouped v JOIN totals t ON t.family=v.family WHERE v.pick=1
UNION ALL
SELECT v.id,v.title,CASE WHEN v.series_key IS NULL OR v.group_id IS NOT NULL THEN 'film' ELSE 'episode' END,
       CASE WHEN v.group_id IS NOT NULL THEN v.group_title||' · '||coalesce(nullif(v.label,''),v.edition,v.title)
         WHEN v.series_key IS NULL THEN trim(coalesce(cast(v.year AS text),'')||' '||coalesce(v.edition,'')||' '||v.genre)
         ELSE v.series||' · '||coalesce(v.season_name,'第'||v.season||'季')||' 第'||v.episode||'集' END||coalesce(' · '||k.label,''),
       '',NULL,v.title||' '||v.file_title||' '||v.genre||' '||coalesce(v.year,'')||' '||coalesce(v.edition,'')||
       ' '||coalesce(k.label,'')||' '||coalesce(v.group_title,'')||' '||coalesce(v.label,'')||
       ' '||coalesce(v.series||' '||coalesce(v.season_name,'第'||v.season||'季')||' 第'||v.episode||'集 '||printf('S%02dE%02d',v.season,v.episode),''),
       0,v.family,0,v.caption,v.position_ms,v.duration_ms
FROM matches v LEFT JOIN media_class_labels k ON k.kind='videos' AND k.item=v.id AND k.digest=v.id WHERE NOT v.family_match";

impl Kind {
    fn key(self) -> &'static str {
        match self {
            Self::Books => "books",
            Self::Comics => "comics",
            Self::Videos => "videos",
            Self::Music => "music",
            Self::Audiobooks => "audiobooks",
            Self::Nas => "nas",
            Self::Nasworks => "nasworks",
        }
    }

    fn page(
        self,
        db: &Connection,
        uid: i64,
        terms: &str,
        phrase: &str,
        offset: u32,
    ) -> Result<Value> {
        let (prefix, body) = match self {
            Self::Books => (metadata::CATALOG, BOOKS),
            Self::Comics => {
                return crate::comic_series::search::page(db, uid, phrase, offset, PAGE);
            }
            Self::Videos => (VIDEO_CTE, VIDEOS),
            Self::Music => ("", MUSIC),
            Self::Audiobooks => ("", AUDIOBOOKS),
            Self::Nas => ("", NAS),
            Self::Nasworks => ("", NAS_WORKS),
        };
        let join = if prefix.is_empty() { "WITH" } else { "," };
        // Keep the original hit identity and add only this account's playback
        // information. The family key stays stable when another episode wins.
        let playback = if matches!(self, Self::Videos) {
            ",family,whole,caption,position_ms,duration_ms"
        } else {
            ""
        };
        let sql=format!("{prefix} {join} items AS ({body})
            SELECT id,title,type,detail,format,parent{playback} FROM items
            WHERE NOT EXISTS(SELECT 1 FROM json_each(?2) term WHERE instr(lower(keywords),lower(term.value))=0)
            ORDER BY CASE WHEN lower(title)=lower(?3) THEN 0 WHEN instr(lower(title),lower(?3))=1 THEN 1
                          WHEN instr(lower(title),lower(?3))>0 THEN 2 ELSE 3 END,
                     secondary,title COLLATE NOCASE,title,type,id LIMIT ?4 OFFSET ?5");
        let mut statement = db.prepare_cached(&sql)?;
        let rows=statement.query_map(params![uid,terms,phrase,PAGE+1,offset],|r|{
            let mut hit=json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"type":r.get::<_,String>(2)?,
                      "detail":r.get::<_,String>(3)?,"format":r.get::<_,String>(4)?,"parent":r.get::<_,Option<String>>(5)?});
            if matches!(self,Self::Videos) {
                hit["watch"]=json!({"family":r.get::<_,Option<String>>(6)?,"whole":r.get::<_,bool>(7)?,
                    "caption":r.get::<_,Option<String>>(8)?,"positionMs":r.get::<_,Option<i64>>(9)?,
                    "durationMs":r.get::<_,Option<i64>>(10)?});
            }
            Ok(hit)
        })?;
        let mut items = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let next = (items.len() > PAGE as usize)
            .then(|| offset.checked_add(PAGE))
            .flatten();
        items.truncate(PAGE as usize);
        if matches!(self, Self::Music | Self::Audiobooks) {
            let mut summaries = std::collections::HashMap::new();
            for hit in &mut items {
                let book = hit["parent"]
                    .as_str()
                    .or_else(|| hit["id"].as_str())
                    .ok_or_else(|| Error::internal("Missing audio work ID"))?;
                if !summaries.contains_key(book) {
                    let info = crate::audiobooks::listening_summary(db, uid, book)?;
                    summaries.insert(book.to_owned(), info);
                }
                hit["listen"] = summaries[book].clone();
            }
        }
        Ok(json!({"kind":self.key(),"items":items,"next":next}))
    }
}
pub async fn search(
    State(store): State<Store>,
    headers: HeaderMap,
    Query(query): Query<Search>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let words: Vec<_> = query.q.split_whitespace().collect();
    if words.is_empty()
        || query.q.chars().count() > 150
        || words.len() > 12
        || query.q.contains('\0')
    {
        return Err(Error::bad("请输入 1 至 150 个字符，最多 12 个关键词"));
    }
    if query.offset > 0 && query.kind.is_none() {
        return Err(Error::bad("翻页时请选择结果类别"));
    }
    let terms = serde_json::to_string(&words).map_err(Error::internal)?;
    let phrase = words.join(" ");
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            crate::file_organizer::browse(&tx, uid)?;
            let mut kinds = vec![Kind::Books, Kind::Videos, Kind::Music, Kind::Audiobooks];
            if query.with_comics {
                kinds.insert(1, Kind::Comics);
            }
            if query.with_nas {
                kinds.push(Kind::Nas);
            }
            if query.with_nas_works {
                kinds.push(Kind::Nasworks);
            }
            let selected = query
                .kind
                .as_ref()
                .map(std::slice::from_ref)
                .unwrap_or(&kinds);
            let groups = selected
                .iter()
                .map(|k| k.page(&tx, uid, &terms, &phrase, query.offset))
                .collect::<Result<Vec<_>>>()?;
            Ok(Json(json!({"groups":groups})))
        })
        .await
}
