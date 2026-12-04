use crate::{
    auth::{session, user},
    db::{Error, Result, Store},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, PartialEq)]
struct Fields {
    title: Option<String>,
    year: Option<u16>,
    genre: String,
    synopsis: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    original_title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detected: Option<Fields>,
    revision: i64,
    #[serde(flatten)]
    fields: Fields,
}

#[derive(Deserialize)]
pub struct Edit {
    revision: i64,
    #[serde(flatten)]
    fields: Fields,
}

fn record(db: &Connection, id: &str, uid: i64) -> Result<Record> {
    db.query_row(
        "SELECT v.title,m.title,m.year,COALESCE(m.genre,''),COALESCE(m.synopsis,''),COALESCE(m.revision,0),
                COALESCE(r.video,f.video),COALESCE(f.title,r.title,f.cleaned),COALESCE(f.year,r.year),COALESCE(r.genre,''),COALESCE(r.synopsis,'')
         FROM videos v LEFT JOIN video_metadata m ON m.video=v.id
         LEFT JOIN video_recognition r ON r.video=v.id LEFT JOIN video_filename_fields f ON f.video=v.id WHERE v.id=?1
           AND (EXISTS(SELECT 1 FROM video_files WHERE video=v.id)
                OR EXISTS(SELECT 1 FROM video_progress WHERE video=v.id AND user_id=?2))",
        params![id, uid],
        |row| Ok(Record {
            original_title: row.get(0)?, revision: row.get(5)?,
            detected: if row.get::<_,Option<String>>(6)?.is_some() {
                Some(Fields {title:row.get(7)?,year:row.get(8)?,genre:row.get(9)?,synopsis:row.get(10)?})
            } else {None},
            fields: Fields { title: row.get(1)?, year: row.get(2)?, genre: row.get(3)?, synopsis: row.get(4)? },
        }),
    ).optional()?.ok_or_else(|| Error(StatusCode::NOT_FOUND, "当前视频库中没有此影片".into()))
}

pub async fn get(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Record>> {
    let key = session(&headers)?;
    store
        .work(move |db| Ok(Json(record(db, &id, user(db, &key)?.id)?)))
        .await
}

impl Fields {
    fn normalized(mut self) -> Result<Self> {
        self.title = self
            .title
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());
        self.genre = self.genre.trim().to_owned();
        self.synopsis = self.synopsis.trim().to_owned();
        for (value, max_len, multiline) in [
            (self.title.as_deref().unwrap_or(""), 240, false),
            (self.genre.as_str(), 160, false),
            (self.synopsis.as_str(), 6000, true),
        ] {
            if value.chars().count() > max_len
                || value
                    .chars()
                    .any(|c| c.is_control() && !(multiline && matches!(c, '\n' | '\r' | '\t')))
            {
                return Err(Error::bad("影片资料超长或含有无效字符"));
            }
        }
        if self.year.is_some_and(|n| !(1..=9999).contains(&n)) {
            return Err(Error::bad("年份须为 1 至 9999 的整数"));
        }
        Ok(self)
    }
}

pub async fn save(
    State(store): State<Store>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(edit): Json<Edit>,
) -> Result<Json<Record>> {
    let key = session(&headers)?;
    store.work(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let actor = user(&tx, &key)?;
        actor.require_admin()?;
        let current = record(&tx, &id, actor.id)?;
        let fields = edit.fields.normalized()?;
        if !(0..=current.revision).contains(&edit.revision) {
            return Err(Error::conflict("资料版本无效，请重新打开影片资料"));
        }
        if current.fields == fields {
            return Ok(Json(current));
        }
        if edit.revision != current.revision {
            return Err(Error::conflict("另一处已修改影片资料，请重新打开核对后保存"));
        }
        tx.execute(
            "INSERT INTO video_metadata(video,title,year,genre,synopsis,revision) VALUES(?,?,?,?,?,1)
             ON CONFLICT(video) DO UPDATE SET title=excluded.title,year=excluded.year,genre=excluded.genre,
               synopsis=excluded.synopsis,revision=video_metadata.revision+1",
            params![id, fields.title, fields.year, fields.genre, fields.synopsis],
        )?;
        let saved = record(&tx, &id, actor.id)?;
        tx.commit()?;
        Ok(Json(saved))
    }).await
}
