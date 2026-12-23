use crate::{
    auth::{digest, session, user},
    db::{Error, Result, Store},
    library::available,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{Html, IntoResponse, Response},
};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

pub async fn identity(State(store): State<Store>, headers: HeaderMap) -> Result<Json<Value>> {
    let key = session(&headers)?;
    store
        .work(move |db| {
            let account = user(db, &key)?;
            let instance: String = db.query_row(
                "SELECT value FROM instance_identity WHERE singleton=1",
                [],
                |r| r.get(0),
            )?;
            Ok(Json(
                json!({"version":1,"organizerVersion":1,"notePages":crate::annotations::NOTE_PAGES,"activityVersion":1,"nasActivityVersion":1,"instance":instance,"account":account.id,"name":account.name}),
            ))
        })
        .await
}

#[derive(Deserialize)]
pub struct Batch {
    #[serde(default, rename = "comicImages")]
    comic_images: bool,
    #[serde(default, rename = "publicationImages")]
    publication_images: bool,
    #[serde(default, rename = "previewNotes")]
    preview_notes: bool,
    pages: Vec<u32>,
    #[serde(default)]
    known: Vec<Option<String>>,
}

pub async fn pages(
    State(store): State<Store>,
    Path(book): Path<String>,
    headers: HeaderMap,
    Json(batch): Json<Batch>,
) -> Result<Json<Value>> {
    let key = session(&headers)?;
    if batch.pages.is_empty()
        || batch.pages.len() > 64
        || (!batch.known.is_empty() && batch.known.len() != batch.pages.len())
        || batch.pages.iter().collect::<HashSet<_>>().len() != batch.pages.len()
    {
        return Err(Error::bad("下载分页批次无效"));
    }
    store
        .work(move |db| {
            let tx = db.transaction()?;
            let uid = user(&tx, &key)?.id;
            available(&tx, uid, &book)?;
            if !batch.publication_images && crate::epub::image_publication(&tx, &book)? {
                return Err(Error::bad("此图册需要下载出版图页，请更新客户端"));
            }
            if !batch.comic_images
                && tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM comic_pages WHERE book=?)",
                    [&book],
                    |r| r.get::<_, bool>(0),
                )?
            {
                return Err(Error::bad("请更新离线书房或 Android 应用后下载漫画图页"));
            }
            let mut q = tx.prepare("SELECT body FROM pages WHERE book=? AND number=?")?;
            let mut result = json!({});
            if batch.preview_notes {
                let first = batch.pages[0];
                let last = batch.pages[batch.pages.len() - 1];
                if batch.pages.len() > 8
                    || !batch
                        .pages
                        .windows(2)
                        .all(|pair| pair[0].checked_add(1) == Some(pair[1]))
                {
                    return Err(Error::bad("接读只支持连续的 1 到 8 页"));
                }
                if let Some(notes) =
                    crate::annotations::preview_notes(&tx, uid, &book, first, last)?
                {
                    result["notes"] = json!(notes);
                }
            }
            let mut items = Vec::with_capacity(batch.pages.len());
            for (index, page) in batch.pages.into_iter().enumerate() {
                let text: String = q
                    .query_row(params![book, page], |r| r.get(0))
                    .optional()?
                    .ok_or_else(|| {
                        Error(StatusCode::NOT_FOUND, "本页不可用，请更新下载范围".into())
                    })?;
                let hash = digest(text.as_bytes());
                let mut item = json!({"page":page,"sha256":hash});
                if batch.known.get(index).and_then(Option::as_ref) != Some(&hash) {
                    item["text"] = Value::String(text);
                }
                items.push(item);
            }
            result["pages"] = Value::Array(items);
            Ok(Json(result))
        })
        .await
}

pub async fn shell() -> Response {
    ([(header::CONTENT_SECURITY_POLICY, "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:; frame-src blob:; media-src blob:; worker-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")], Html(include_str!("../../web/offline/index.html"))).into_response()
}
pub async fn worker() -> Response {
    crate::javascript(include_str!("../../web/offline/worker.js")).into_response()
}
pub async fn edition_style() -> Response {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("../../web/offline/edition.css"),
    )
        .into_response()
}
pub async fn appearance_script() -> Response {
    crate::javascript(include_str!("../../web/offline/appearance.js")).into_response()
}
pub async fn appearance_style() -> Response {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("../../web/offline/appearance.css"),
    )
        .into_response()
}
pub async fn asset(Path(name): Path<String>) -> Response {
    match name.as_str() {
        "appearance.js" => appearance_script().await,
        "appearance.css" => appearance_style().await,
        "reading-gestures.js" => {
            crate::javascript(include_str!("../../web/offline/reading-gestures.js")).into_response()
        }
        "reading-presets.js" => {
            crate::javascript(include_str!("../../web/offline/reading-presets.js")).into_response()
        }
        "excerpt.js" => {
            crate::javascript(include_str!("../../web/offline/excerpt.js")).into_response()
        }
        "text-flow.js" => {
            crate::javascript(include_str!("../../web/offline/text-flow.js")).into_response()
        }
        "navigator.js" => {
            crate::javascript(include_str!("../../web/offline/navigator.js")).into_response()
        }
        "navigator.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/offline/navigator.css"),
        )
            .into_response(),
        "pdf-assets.json" => (
            [(header::CONTENT_TYPE, "application/json")],
            include_str!("../../web/offline/pdf-assets.json"),
        )
            .into_response(),
        "pdf-layout.js" => {
            crate::javascript(include_str!("../../web/pdf-layout.js")).into_response()
        }
        "pdf-figures.js" => {
            crate::javascript(include_str!("../../web/pdf-figures.js")).into_response()
        }
        "comic.js" => crate::javascript(include_str!("../../web/comic.js")).into_response(),
        "comic-strip.js" => {
            crate::javascript(include_str!("../../web/comic-strip.js")).into_response()
        }
        "comic.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/comic.css"),
        )
            .into_response(),
        "pdf-reader.js" => {
            crate::javascript(include_str!("../../web/pdf-reader.js")).into_response()
        }
        "pdf-tab-worker.mjs" => {
            crate::javascript(include_str!("../../web/offline/pdf-tab-worker.mjs")).into_response()
        }
        "pdf.js" => crate::javascript(include_str!("../../web/offline/pdf.js")).into_response(),
        "pdf-reader.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/pdf-reader.css"),
        )
            .into_response(),
        "edition.css" => edition_style().await,
        "edition-layout.js" => {
            crate::javascript(include_str!("../../web/offline/edition-layout.js")).into_response()
        }
        "edition-text.js" => {
            crate::javascript(include_str!("../../web/offline/edition-text.js")).into_response()
        }
        "edition.js" => crate::javascript(include_str!("../../web/edition.js")).into_response(),
        "publication.js" => {
            crate::javascript(include_str!("../../web/offline/publication.js")).into_response()
        }
        "note-export.js" => {
            crate::javascript(include_str!("../../web/offline/note-export.js")).into_response()
        }
        "note-list.js" => {
            crate::javascript(include_str!("../../web/offline/note-list.js")).into_response()
        }
        "title-picker.js" => {
            crate::javascript(include_str!("../../web/offline/title-picker.js")).into_response()
        }
        "local-restore.js" => {
            crate::javascript(include_str!("../../web/offline/local-restore.js")).into_response()
        }
        "local-notebook.js" => {
            crate::javascript(include_str!("../../web/offline/local-notebook.js")).into_response()
        }
        "reviews.js" => {
            crate::javascript(include_str!("../../web/offline/reviews.js")).into_response()
        }
        "bookmarks.js" => {
            crate::javascript(include_str!("../../web/offline/bookmarks.js")).into_response()
        }
        "mark-control.js" => {
            crate::javascript(include_str!("../../web/offline/mark-control.js")).into_response()
        }
        "text-finder.js" => {
            crate::javascript(include_str!("../../web/offline/text-finder.js")).into_response()
        }
        "download-search.js" => {
            crate::javascript(include_str!("../../web/offline/download-search.js")).into_response()
        }
        "text-projection.js" => {
            crate::javascript(include_str!("../../web/offline/text-projection.js")).into_response()
        }
        "chapter-location.js" => {
            crate::javascript(include_str!("../../web/offline/chapter-location.js")).into_response()
        }
        "device-session.js" => {
            crate::javascript(include_str!("../../web/offline/device-session.js")).into_response()
        }
        "activity-meter.js" => {
            crate::javascript(include_str!("../../web/offline/activity-meter.js")).into_response()
        }
        "store.js" => crate::javascript(include_str!("../../web/offline/store.js")).into_response(),
        "series-queue.js" => {
            crate::javascript(include_str!("../../web/offline/series-queue.js")).into_response()
        }
        "series-previews.js" => {
            crate::javascript(include_str!("../../web/offline/series-previews.js")).into_response()
        }
        "issue-batch.js" => {
            crate::javascript(include_str!("../../web/offline/issue-batch.js")).into_response()
        }
        "series.js" => {
            crate::javascript(include_str!("../../web/offline/series.js")).into_response()
        }
        "sync.js" => crate::javascript(include_str!("../../web/offline/sync.js")).into_response(),
        "narration.js" => {
            crate::javascript(include_str!("../../web/offline/narration.js")).into_response()
        }
        "book-transfer.js" => {
            crate::javascript(include_str!("../../web/offline/book-transfer.js")).into_response()
        }
        "media-store.js" => {
            crate::javascript(include_str!("../../web/offline/media-store.js")).into_response()
        }
        "audio-guide.js" => {
            crate::javascript(include_str!("../../web/offline/audio-guide.js")).into_response()
        }
        "music-queue.js" => {
            crate::javascript(include_str!("../../web/offline/music-queue.js")).into_response()
        }
        "download-budget.js" => {
            crate::javascript(include_str!("../../web/offline/download-budget.js")).into_response()
        }
        "group-downloads.js" => {
            crate::javascript(include_str!("../../web/offline/group-downloads.js")).into_response()
        }
        "list-order.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/offline/list-order.css"),
        )
            .into_response(),
        "list-order.js" => {
            crate::javascript(include_str!("../../web/offline/list-order.js")).into_response()
        }
        "list-management.js" => {
            crate::javascript(include_str!("../../web/offline/list-management.js")).into_response()
        }
        "list-edits.js" => {
            crate::javascript(include_str!("../../web/offline/list-edits.js")).into_response()
        }
        "reading-run.js" => {
            crate::javascript(include_str!("../../web/offline/reading-run.js")).into_response()
        }
        "playlist.js" => {
            crate::javascript(include_str!("../../web/offline/playlist.js")).into_response()
        }
        "media-sets.js" => {
            crate::javascript(include_str!("../../web/offline/media-sets.js")).into_response()
        }
        "media.js" => crate::javascript(include_str!("../../web/offline/media.js")).into_response(),
        "cinema.js" => {
            crate::javascript(include_str!("../../web/offline/cinema.js")).into_response()
        }
        "media-time.js" => {
            crate::javascript(include_str!("../../web/media-time.js")).into_response()
        }
        "cinema.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/offline/cinema.css"),
        )
            .into_response(),
        "listening.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/offline/listening.css"),
        )
            .into_response(),
        "reader.js" => {
            crate::javascript(include_str!("../../web/offline/reader.js")).into_response()
        }
        "sha256.js" => {
            crate::javascript(include_str!("../../web/vendor/js-sha256/sha256.js")).into_response()
        }
        "text-tools.js" => {
            crate::javascript(include_str!("../../web/offline/text-tools.js")).into_response()
        }
        "text-tools.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/offline/text-tools.css"),
        )
            .into_response(),
        "film-picker.js" => {
            crate::javascript(include_str!("../../web/offline/film-picker.js")).into_response()
        }
        "film-picker.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/offline/film-picker.css"),
        )
            .into_response(),
        "book-picker.js" => {
            crate::javascript(include_str!("../../web/offline/book-picker.js")).into_response()
        }
        "book-picker.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/offline/book-picker.css"),
        )
            .into_response(),
        "group-cache.js" => {
            crate::javascript(include_str!("../../web/offline/group-cache.js")).into_response()
        }
        "membership.js" => {
            crate::javascript(include_str!("../../web/offline/membership.js")).into_response()
        }
        "visibility.js" => {
            crate::javascript(include_str!("../../web/offline/visibility.js")).into_response()
        }
        "downloads.js" => {
            crate::javascript(include_str!("../../web/offline/downloads.js")).into_response()
        }
        "bookplate.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/offline/bookplate.css"),
        )
            .into_response(),
        "bookplate.js" => {
            crate::javascript(include_str!("../../web/offline/bookplate.js")).into_response()
        }
        "series-jackets.js" => {
            crate::javascript(include_str!("../../web/offline/series-jackets.js")).into_response()
        }
        "notebook.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/notebook.css"),
        )
            .into_response(),
        "downloads.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/offline/downloads.css"),
        )
            .into_response(),
        "style.css" => (
            [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
            include_str!("../../web/offline/style.css"),
        )
            .into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}
