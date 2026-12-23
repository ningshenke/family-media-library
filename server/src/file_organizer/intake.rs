//! Pick from the visible catalog without leaving a tag or folder. Explicit
//! picks may span searches. A whole-result pick is tied to just one query.
use super::{PAGE_SIZE, Targets, View, edit_files, group_type, page_rows, prepare_view, settings};
use crate::{
    auth::{preference_owner, session, user},
    db::{Error, Result, Store},
};
use axum::{Json, extract::State, http::HeaderMap};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Filter {
    kind: String,
    q: String,
}

impl Filter {
    fn view(self, group: i64) -> Result<View> {
        let view = View {
            space: "all".into(),
            order: "series".into(),
            page: Some(0),
            kind: self.kind,
            q: self.q,
            intake: Some(group),
            ..View::default()
        };
        view.validate()?;
        Ok(view)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    owner: String,
    revision: String,
    group: i64,
    filter: Filter,
    page: u32,
}

pub async fn preview(
    State(store): State<Store>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    let view = request.filter.view(request.group)?;
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            if preference_owner(&tx, uid)? != request.owner
                || settings(&tx, uid)?.0 != request.revision
            {
                return Err(Error::conflict("分组已变化，请返回我的文件并刷新。"));
            }
            group_type(&tx, uid, request.group)?;
            prepare_view(&tx, uid, &view)?;
            let window = page_rows(&tx, uid, &view, request.page as usize, None)?;
            Ok(Json(json!({
                "page": request.page, "pageSize": PAGE_SIZE, "total": window.total,
                "snapshot": window.snapshot, "files": window.files,
            })))
        })
        .await
}

pub(super) fn add(
    db: &Connection,
    uid: i64,
    group: i64,
    filter: Filter,
    targets: Targets,
) -> Result<()> {
    group_type(db, uid, group)?;
    let view = filter.view(group)?;
    let explicit = matches!(targets, Targets::Items(_));
    let files = targets.resolve(db, uid, &view)?;
    if explicit {
        // A selected file can be outside the final search. Check the common
        // eligibility criteria, then let edit_files enforce access and comic
        // ownership in this same transaction.
        let mut unavailable = db.prepare(
            "SELECT 1 FROM organizer_omitted WHERE owner=?1 AND kind=?2 AND item=?3
             UNION ALL SELECT 1 FROM organizer_members
             WHERE owner=?1 AND kind=?2 AND item=?3 AND group_id=?4",
        )?;
        let mut seen = std::collections::HashSet::new();
        for f in &files {
            if !seen.insert(f) || unavailable.exists(params![uid, f.kind, f.id, group])? {
                return Err(Error::conflict("文件重复或已不在可选范围，请重新选择。"));
            }
        }
    }
    edit_files(db, uid, Some(group), true, &files)
}
