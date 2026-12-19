//! An audiobook selection has one player cursor, but each work retains its
//! own independent, optimistic audio_progress revision. Nothing is inserted
//! into a music list. A stream ticket is limited to the selected chapters.
use super::*;
use crate::file_organizer::playback::Request;

fn changed() -> Error {
    Error::conflict("连听章节或收听进度已变化，请从我的文件重新选择。")
}

pub async fn open(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store.work(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uid=user(&tx,&key)?.id;
        let (ids,at)=request.spoken(&tx,uid)?;
        let control=token();
        let stream=token();
        let recovery=token();
        tx.execute("DELETE FROM listening_runs WHERE expires<=unixepoch() AND resume_until<=unixepoch()",[])?;
        tx.execute("DELETE FROM listening_runs WHERE id IN (SELECT id FROM listening_runs
           WHERE session_digest=? ORDER BY id DESC LIMIT -1 OFFSET 7)",[&key])?;
        tx.execute("INSERT INTO listening_runs(control,stream,recovery,session_digest,current_part,expires)
            VALUES(?,?,?,?,?,unixepoch()+28800)",params![digest(control.as_bytes()),digest(stream.as_bytes()),recovery,key,at as i64])?;
        let run=tx.last_insert_rowid();
        {
            let mut insert=tx.prepare("INSERT INTO listening_parts(run,ordinal,book,chapter,book_revision)
                SELECT ?1,?2,c.book,c.id,coalesce(p.revision,0) FROM audio_chapters c
                LEFT JOIN audio_progress p ON p.book=c.book AND p.user_id=?3
                WHERE c.id=?4 AND c.available AND NOT c.is_music")?;
            for (i,id) in ids.iter().enumerate(){
                if insert.execute(params![run,i as i64,uid,id])?!=1{return Err(changed())}
            }
        }
        tx.commit()?;
        Ok(Json(json!({"control":control,"stream":stream,"recovery":recovery,"spoken":true})))
    }).await
}

pub(super) struct Run {
    id: i64,
    uid: i64,
    at: i64,
    serial: i64,
}

pub(super) fn lookup(db: &Connection, key: &str) -> Result<Option<Run>> {
    Ok(db.query_row("SELECT r.id,s.user_id,r.current_part,r.serial FROM listening_runs r
       JOIN sessions s ON s.digest=r.session_digest WHERE r.control=? AND r.expires>unixepoch() AND s.expires>unixepoch()",
       [key],|r|Ok(Run{id:r.get(0)?,uid:r.get(1)?,at:r.get(2)?,serial:r.get(3)?})).optional()?)
}

pub(crate) fn work(
    db: &Connection,
    key: &str,
    chapter: Option<&str>,
) -> Result<Option<(i64, String)>> {
    let Some(run) = lookup(db, key)? else {
        return Ok(None);
    };
    let book=db.query_row("SELECT i.book FROM listening_parts i JOIN audio_chapters c ON c.book=i.book AND c.id=i.chapter
        WHERE run=?1 AND c.available AND NOT c.is_music AND
        ((?2 IS NULL AND i.ordinal=?3) OR i.chapter=?2)",params![run.id,chapter,run.at],|r|r.get(0)).optional()?.ok_or_else(missing)?;
    Ok(Some((run.uid, book)))
}

pub(super) fn stream_work(db: &Connection, key: &str, chapter: &str) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT i.book FROM listening_runs r
        JOIN sessions s ON s.digest=r.session_digest JOIN listening_parts i ON i.run=r.id
        JOIN audio_chapters c ON i.chapter=c.id AND i.book=c.book
        WHERE r.stream=? AND i.chapter=? AND r.expires>unixepoch() AND s.expires>unixepoch()
        AND c.available AND NOT c.is_music",
            params![key, chapter],
            |r| r.get(0),
        )
        .optional()?)
}

fn position(db: &Connection, run: &Run, chapter: &str, book: &str) -> Result<Value> {
    let mut value = progress(db, run.uid, book)?;
    if value["chapter"] != chapter {
        value = json!({"chapter":chapter,"positionMs":0,"durationMs":0});
    }
    value["revision"] = json!(run.serial);
    Ok(value)
}

impl Run {
    pub(super) fn plan(&self, db: &Connection) -> Result<Value> {
        let mut q=db.prepare("SELECT i.chapter,i.book,c.title,c.mime,c.album,i.book_revision,
           coalesce(p.revision,0),CASE WHEN p.chapter=i.chapter AND p.position_ms<p.duration_ms THEN p.position_ms ELSE 0 END
           FROM listening_parts i JOIN audio_display c ON c.book=i.book AND c.id=i.chapter
           LEFT JOIN audio_progress p ON p.book=i.book AND p.user_id=?1
           WHERE i.run=?2 AND c.available AND NOT c.is_music
           AND NOT EXISTS(SELECT 1 FROM organizer_omitted o WHERE o.owner=?1 AND o.kind='audiobooks' AND o.item=i.chapter)
           ORDER BY i.ordinal")?;
        let mut chapters = Vec::new();
        let mut rows = q.query(params![self.uid, self.id])?;
        while let Some(r) = rows.next()? {
            if r.get::<_, i64>(5)? != r.get::<_, i64>(6)? {
                return Err(changed());
            }
            let id: String = r.get(0)?;
            let book: String = r.get(1)?;
            let name: String = r.get(2)?;
            let album: String = r.get(4)?;
            let title = format!("{album} · {name}");
            chapters.push(json!({"id":id,"book":book,"title":title,"album":album,
              "type":r.get::<_,String>(3)?,"resumeMs":r.get::<_,i64>(7)?}));
        }
        let count: i64 = db.query_row(
            "SELECT count(*) FROM listening_parts WHERE run=?",
            [self.id],
            |r| r.get(0),
        )?;
        if chapters.len() as i64 != count {
            return Err(changed());
        }
        let at = self.at as usize;
        let item = chapters.get(at).ok_or_else(changed)?;
        let chapter = item["id"].as_str().ok_or_else(changed)?;
        let book = item["book"].as_str().ok_or_else(changed)?;
        let saved = position(db, self, chapter, book)?;
        let mut from = item;
        if self.serial > 0 && saved["positionMs"] == saved["durationMs"] {
            from = chapters.get(at + 1).ok_or_else(changed)?;
        }
        let rate = db
            .query_row(
                "SELECT percent FROM audio_rates WHERE user_id=? AND music=0",
                [self.uid],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            .unwrap_or(100);
        let play = json!({"chapter":from["id"],"positionMs":from["resumeMs"]});
        Ok(
            json!({"id":"spoken","title":"有声书连听","kind":"audiobook","spoken":true,
            "spokenActivityVersion":1,"chapters":chapters,"ratePercent":rate,"playFrom":play,"progress":saved}),
        )
    }

    pub(super) fn save(&self, db: &Connection, input: &Checkpoint) -> Result<Value> {
        let (book,index,expected):(String,i64,i64)=db.query_row(
            "SELECT i.book,i.ordinal,i.book_revision FROM listening_parts i JOIN audio_chapters c ON c.book=i.book AND c.id=i.chapter
             WHERE i.run=? AND i.chapter=? AND c.available AND NOT c.is_music",params![self.id,input.chapter],
             |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or_else(missing)?;
        let prior = progress(db, self.uid, &book)?;
        if prior["revision"] != expected {
            return Err(changed());
        }
        if input.revision != self.serial {
            if input.revision.checked_add(1) == Some(self.serial)
                && self.at == index
                && prior["chapter"] == input.chapter
                && prior["positionMs"] == input.position_ms
                && prior["durationMs"] == input.duration_ms
            {
                return position(db, self, &input.chapter, &book);
            }
            return Err(changed());
        }
        write_position(db, self.uid, &book, input)?;
        db.execute(
            "UPDATE listening_parts SET book_revision=book_revision+1 WHERE run=? AND book=?",
            params![self.id, book],
        )?;
        db.execute("UPDATE listening_runs SET serial=serial+1,current_part=?,resume_until=unixepoch()+604800 WHERE id=?",params![index,self.id])?;
        db.execute("UPDATE audio_recovery SET revision=NULL WHERE revision IS NOT NULL AND session_digest IN
              (SELECT digest FROM sessions WHERE user_id=?)",[self.uid])?;
        invalidate(db, self.uid, Some(self.id))?;
        Ok(
            json!({"chapter":input.chapter,"positionMs":input.position_ms,"durationMs":input.duration_ms,"revision":self.serial+1}),
        )
    }
}

// A newly active player supersedes automatic process recovery, not the
// user's saved progress or the media queue on another device.
pub(crate) fn invalidate(db: &Connection, uid: i64, except: Option<i64>) -> Result<()> {
    db.execute(
        "UPDATE listening_runs SET resume_until=0 WHERE resume_until>0 AND id IS NOT ?
        AND session_digest IN (SELECT digest FROM sessions WHERE user_id=?)",
        params![except, uid],
    )?;
    Ok(())
}

pub(super) fn recover(db: &Connection, key: &str, id: &str) -> Result<Option<Value>> {
    let eligible: Option<bool> = db
        .query_row(
            "SELECT resume_until>unixepoch() AND serial>0
        FROM listening_runs WHERE session_digest=? AND recovery=?",
            params![key, id],
            |r| r.get(0),
        )
        .optional()?;
    match eligible {
        None => return Ok(None),
        Some(false) => return Err(changed()),
        Some(true) => {}
    }
    let control = token();
    let stream = token();
    let hash = digest(control.as_bytes());
    db.execute("UPDATE listening_runs SET control=?,stream=?,expires=unixepoch()+28800 WHERE recovery=? AND session_digest=?",
        params![hash,digest(stream.as_bytes()),id,key])?;
    let run = lookup(db, &hash)?.ok_or_else(expired)?;
    run.plan(db)?;
    Ok(Some(
        json!({"control":control,"stream":stream,"recovery":id,"revision":run.serial,"spoken":true}),
    ))
}
