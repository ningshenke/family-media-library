#![recursion_limit = "256"]

mod activity;
mod annotations;

mod audio_guide;
mod audio_upload;
mod audiobook_scan;
mod audiobooks;
mod auth;
pub mod backup;
mod book_replacements;
mod book_upload;
mod bookmarks;
mod browse;
mod comic;
mod comic_series;
mod corrections;
mod covers;
pub mod db;
mod edition;
mod edition_css;
mod edition_html;
mod edition_positions;
mod episode_names;
mod epub;
mod epub_fonts;
mod family_search;
mod file_organizer;
mod film_lookup;
mod format;
mod home;
mod home_layout;
mod kindle;
mod kindle_html;
mod library;
mod locator;
mod matroska_tracks;
mod media_art;
mod media_settings;
mod metadata;
mod missing_media;
mod music;
mod music_artists;
mod music_lists;
mod music_lookup;
mod narration;
mod notebook;
mod notebook_restore;
mod offline;
mod offline_media;
mod opds;
mod opds_input;
mod openlist;
mod originals;
mod outbound;
mod pdf;
mod progress;
mod publication_nav;
mod queue_player;
mod reading_ai;
mod reading_presets;
mod reading_status;
mod search;
mod speech;
mod subtitle_text;
mod title_picker;
mod track_metadata;
mod txt_layout;
mod upload_directory;
mod upload_io;
mod video;
mod video_audio;
mod video_filename;
mod video_metadata;
mod video_poster;
mod video_preview;
mod video_recognition;
mod video_remux;
mod video_rules;
mod video_scan;
mod video_stream;
mod video_subtitle;
mod video_upload;
mod video_versions;
mod video_worker;
mod watch_history;
pub use auth::setup_code;
use axum::{
    Json, Router,
    http::{StatusCode, header},
    response::Html,
    routing::{delete, get, post, put},
};
pub use library::scan_offline;
use serde_json::{Value, json};
use tower_http::compression::{CompressionLayer, CompressionLevel, predicate::SizeAbove};

fn javascript(source: &'static str) -> ([(header::HeaderName, &'static str); 1], &'static str) {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        source,
    )
}

pub fn router(store: db::Store) -> Router {
    Router::new()
        .route("/favicon.ico", get(|| async { StatusCode::NO_CONTENT }))
        .route("/room.js", get(|| async { javascript(include_str!("../../web/room.js")) }))
        .route("/book-gallery.js", get(|| async { javascript(include_str!("../../web/book-gallery.js")) }))
        .route("/book-gallery.css", get(|| async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], include_str!("../../web/book-gallery.css")) }))
        .route("/notebook.css", get(|| async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], include_str!("../../web/notebook.css")) }))
        .route("/bookplate.js",get(|| async {javascript(include_str!("../../web/offline/bookplate.js"))}))
        .route("/bookplate.css", get(|| async {
            ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], include_str!("../../web/offline/bookplate.css"))
        }))
        .route("/room.css", get(|| async {
            ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], include_str!("../../web/room.css"))
        }))
        .route("/river-evening.webp", get(|| async {
            ([(header::CONTENT_TYPE, "image/webp")], include_bytes!("../../web/river-evening.webp").as_slice())
        }))
        .route("/reading-room.webp", get(|| async {
            ([(header::CONTENT_TYPE, "image/webp")], include_bytes!("../../web/reading-room.webp").as_slice())
        }))
        .route(
            "/",
            get(|| async { Html(include_str!("../../web/index.html")) }),
        )
        .route(
            "/app.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/app.js"),
                )
            }),
        )
        .route("/text-finder.js", get(|| async { javascript(include_str!("../../web/offline/text-finder.js")) }))
        .route(
            "/reading-tools.js",
            get(|| async {
                ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], include_str!("../../web/reading-tools.js"))
            }),
        )
        .route(
            "/styles.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../../web/styles.css"),
                )
            }),
        )
        .route("/statistics.js", get(|| async {javascript(include_str!("../../web/statistics.js"))}))
        .route("/api/v1/me/activity", axum::routing::put(activity::record).layer(axum::extract::DefaultBodyLimit::max(32768)))
        .route("/api/v1/me/activity/summary",post(activity::summary).layer(axum::extract::DefaultBodyLimit::max(16384)))
        .route("/api/v1/listen/activity",axum::routing::put(activity::listen).layer(axum::extract::DefaultBodyLimit::max(8192)))
        .route("/watch-history.js", get(|| async { javascript(include_str!("../../web/watch-history.js")) }))
        .route("/api/v1/watch-history", get(watch_history::list))
        .route("/api/v1/home", get(home::resume))
        .route("/api/v1/me/home-layout",get(home_layout::get).put(home_layout::save).layer(axum::extract::DefaultBodyLimit::max(81920)))
        .route("/api/v1/home/arrivals", get(home::arrivals))
        .route("/home.js", get(|| async { javascript(include_str!("../../web/home.js")) }))
        .route("/home-layout.js",get(|| async {javascript(include_str!("../../web/home-layout.js"))}))
        .route("/home-layout.css",get(|| async { ([(header::CONTENT_TYPE,"text/css; charset=utf-8")],include_str!("../../web/home-layout.css")) }))
        .route("/excerpt.js",get(|| async {javascript(include_str!("../../web/offline/excerpt.js"))}))
        .route("/text-tools.js",get(|| async {javascript(include_str!("../../web/offline/text-tools.js"))}))
        .route("/text-tools.css",get(|| async { ([(header::CONTENT_TYPE,"text/css; charset=utf-8")],include_str!("../../web/offline/text-tools.css")) }))
        .route("/device-session.js",get(|| async {javascript(include_str!("../../web/offline/device-session.js"))}))
        .route("/appearance.js",get(offline::appearance_script))
        .route("/appearance.css",get(offline::appearance_style))
        .route("/reading-presets.js",get(|| async {javascript(include_str!("../../web/offline/reading-presets.js"))}))
        .route("/text-flow.js",get(|| async {javascript(include_str!("../../web/offline/text-flow.js"))}))
        .route("/navigator.js",get(|| async {javascript(include_str!("../../web/offline/navigator.js"))}))
        .route("/reading-gestures.js",get(|| async {javascript(include_str!("../../web/offline/reading-gestures.js"))}))
        .route("/navigator.css",get(|| async { ([(header::CONTENT_TYPE,"text/css; charset=utf-8")],include_str!("../../web/offline/navigator.css")) }))
        .route("/search-pages.js",get(|| async {javascript(include_str!("../../web/offline/download-search.js"))}))
        .route("/media-time.js",get(|| async {javascript(include_str!("../../web/media-time.js"))}))
        // Android and the offline worker can supply older assets under
        // /offline/. The online player must match the running server's UI.
        .route("/cinema.js",get(|| async {javascript(include_str!("../../web/offline/cinema.js"))}))
        .route("/cinema.css",get(|| async { ([(header::CONTENT_TYPE,"text/css; charset=utf-8")],include_str!("../../web/offline/cinema.css")) }))
        .route("/video-rules.js",get(||async { javascript(include_str!("../../web/video-rules.js")) }))
        .route("/video-metadata.js",get(||async { javascript(include_str!("../../web/video-metadata.js")) }))
        .route("/video-subtitles.js", get(|| async { javascript(include_str!("../../web/video-subtitles.js")) }))
        .route("/video.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], include_str!("../../web/video.js")) }))
        .route("/film-library.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], include_str!("../../web/film-library.js")) }))
        .route("/film-library.css", get(|| async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], include_str!("../../web/film-library.css")) }))
        .route("/text-projection.js",get(||async { javascript(include_str!("../../web/offline/text-projection.js")) }))
        .route("/corrections.js",get(||async { javascript(include_str!("../../web/corrections.js")) }))
        .route("/chapter-location.js",get(||async { javascript(include_str!("../../web/offline/chapter-location.js")) }))
        .route("/txt-layout.js",get(||async { javascript(include_str!("../../web/txt-layout.js")) }))
        .route("/covers.js",get(||async { javascript(include_str!("../../web/covers.js")) }))
        .route("/metadata.js",get(||async { javascript(include_str!("../../web/metadata.js")) }))
        .route("/batch-book-metadata.js",get(||async {javascript(include_str!("../../web/batch-book-metadata.js"))}))
        .route("/shelf.js",get(||async { javascript(include_str!("../../web/shelf.js")) }))
        .route("/api/v1/me/organizer/covers/{group}/{stamp}",get(file_organizer::covers::image))
        .route("/api/v1/me/organizer/candidates",post(file_organizer::intake::preview).layer(axum::extract::DefaultBodyLimit::max(8192)))
        .route("/api/v1/me/organizer/restore",post(file_organizer::restore).layer(axum::extract::DefaultBodyLimit::max(8192)))
        .route("/api/v1/me/organizer/positions",post(file_organizer::positions).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/api/v1/me/organizer/downloads",post(file_organizer::downloads::preview).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/api/v1/me/organizer/reading/lists",get(file_organizer::playback::reading::named::directory).post(file_organizer::playback::reading::named::handle).layer(axum::extract::DefaultBodyLimit::max(1048576)))
        .route("/api/v1/me/organizer/reading",get(file_organizer::playback::reading::offline).post(file_organizer::playback::reading::handle).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/api/v1/me/organizer/playback",post(file_organizer::playback::preview).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/api/v1/me/organizer/starts",post(file_organizer::playback::starts::search).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/api/v1/me/organizer/copies",post(file_organizer::copies::get).put(file_organizer::copies::save).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/api/v1/me/organizer",get(file_organizer::get).put(file_organizer::save).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/reading-list.js",get(||async { javascript(include_str!("../../web/reading-list.js")) }))
        .route("/group-intake.js",get(||async { javascript(include_str!("../../web/group-intake.js")) }))
        .route("/file-organizer.js",get(||async { javascript(include_str!("../../web/file-organizer.js")) }))
        .route("/file-organizer.css",get(||async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], include_str!("../../web/file-organizer.css")) }))
        .route("/family-search.js",get(||async { javascript(include_str!("../../web/family-search.js")) }))
        .route("/api/v1/library-search",get(family_search::search))
        .route("/browse.js",get(||async { javascript(include_str!("../../web/browse.js")) }))
        .route("/book-upload.js",get(||async { javascript(include_str!("../../web/book-upload.js")) }))
        .route("/missing-media.js",get(||async { javascript(include_str!("../../web/missing-media.js")) }))
        .route("/originals.js",get(||async { javascript(include_str!("../../web/originals.js")) }))
        .route("/upload.js",get(||async { javascript(include_str!("../../web/upload.js")) }))
        .route("/video-upload.js",get(|| async { javascript(include_str!("../../web/video-upload.js")) }))
        .route("/video-hash.js",get(|| async { javascript(include_str!("../../web/video-hash.js")) }))
        .route("/vendor/js-sha256/sha256.js",get(|| async { javascript(include_str!("../../web/vendor/js-sha256/sha256.js")) }))
        .route("/vendor/js-sha256/LICENSE.txt",get(|| async { include_str!("../../web/vendor/js-sha256/LICENSE.txt") }))
        .route("/api/v1/settings/library-shelf",get(browse::settings).put(browse::configure))
        .route("/api/v1/library/browse",get(browse::directory))
        .route("/api/v1/library/browse/review",post(reading_status::picks::review).layer(axum::extract::DefaultBodyLimit::max(2 * 1024 * 1024)))
        .route("/api/v1/library/browse/commit",post(reading_status::picks::commit).layer(axum::extract::DefaultBodyLimit::max(2 * 1024 * 1024)))
        .route("/api/v1/library/browse/shelf",post(browse::change_shelf).layer(axum::extract::DefaultBodyLimit::max(262144)))
        .route("/book-replacements.js",get(||async { javascript(include_str!("../../web/book-replacements.js")) }))
        .route("/api/v1/book-replacements/preview",post(book_replacements::preview))
        .route("/api/v1/book-replacements/apply",post(book_replacements::apply))
        .route("/api/v1/book-replacements/archive",post(book_replacements::archive))
        .route("/api/v1/originals/{kind}",get(originals::catalog).post(originals::start))
        .route("/api/v1/originals/{kind}/disk-files",get(originals::pairing::disk::browse))
        .route("/api/v1/originals/{kind}/pair-candidates",get(originals::pairing::candidates))
        .route("/api/v1/originals/{kind}/pair",post(originals::pairing::pair))
        .route("/api/v1/originals/{kind}/jobs",get(originals::jobs))
        .route("/api/v1/original-jobs/{id}",post(originals::act))
        .route("/api/v1/upload-directories/{kind}",get(upload_directory::browse).post(upload_directory::create))
        .route("/api/v1/settings/book-uploads",get(book_upload::settings).put(book_upload::configure))
        .route("/api/v1/book-uploads",get(book_upload::list).post(book_upload::start))
        .route("/api/v1/book-uploads/batch",post(book_upload::batch).layer(axum::extract::DefaultBodyLimit::max(32768)))
        .route("/api/v1/book-uploads/{id}",get(book_upload::get).put(book_upload::append).delete(book_upload::cancel))
        .route("/api/v1/book-uploads/{id}/finish",post(book_upload::finish))
        .route("/audio-upload.js",get(||async {javascript(include_str!("../../web/audio-upload.js"))}))
        .route("/api/v1/audio-uploads",get(audio_upload::list).post(audio_upload::start))
        .route("/api/v1/audio-uploads/{id}",axum::routing::put(audio_upload::append).delete(audio_upload::cancel))
        .route("/api/v1/audio-uploads/{id}/finish",post(audio_upload::finish))
        .route("/api/v1/video-uploads", get(video_upload::list).post(video_upload::start))
        .route("/api/v1/video-uploads/{id}", get(video_upload::get).put(video_upload::append).delete(video_upload::cancel))
        .route("/api/v1/video-uploads/{id}/finish", post(video_upload::finish))
        .route("/listening-controls.js",get(|| async {javascript(include_str!("../../web/listening-controls.js"))}))
        .route("/track-metadata.js",get(||async {javascript(include_str!("../../web/track-metadata.js"))}))
        .route("/audiobooks.js",get(|| async {javascript(include_str!("../../web/audiobooks.js"))}))
        .route("/sound-library.js",get(|| async {javascript(include_str!("../../web/sound-library.js"))}))
        .route("/sound-library.css", get(|| async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], include_str!("../../web/sound-library.css")) }))
        .route("/now-playing.js",get(|| async {javascript(include_str!("../../web/now-playing.js"))}))
        .route("/music-lists.js", get(||async{javascript(include_str!("../../web/music-lists.js"))}))
        .route("/api/v1/music/lists",get(music_lists::catalog).post(music_lists::create))
        .route("/api/v1/music/lists/{id}",get(music_lists::detail).put(music_lists::edit))
        .route("/api/v1/music/queue/play",post(queue_player::open))
        .route("/api/v1/music/player",get(queue_player::plan).put(queue_player::save))
        .route("/api/v1/music/player/queue",put(queue_player::edit))
        .route("/api/v1/music/player/playlists",put(queue_player::playlists).layer(axum::extract::DefaultBodyLimit::max(4096)))
        .route("/api/v1/music/player/mode",put(queue_player::mode))
        .route("/api/v1/music/player/rate",put(queue_player::rate))
        .route("/api/v1/music/player/activity",put(queue_player::activity))
        .route("/api/v1/music/songs",get(music_artists::songs))
        .route("/api/v1/music/artists",get(music_artists::list))
        .route("/api/v1/music/artists/tracks",get(music_artists::detail))
        .route("/api/v1/audio-works/{id}/resume",get(audiobooks::resume))
        .route("/api/v1/music/albums",get(music::list))
        .route("/api/v1/music/albums/{id}",get(music::album))
        .route("/api/v1/music/albums/{id}/play",post(audiobooks::play_music))
        .route("/api/v1/music/tracks/{id}/metadata",get(track_metadata::get).put(track_metadata::save).layer(axum::extract::DefaultBodyLimit::max(16384)))
        .route("/api/v1/admin/music/lookup",post(music_lookup::search).layer(axum::extract::DefaultBodyLimit::max(4096)))
        .route("/api/v1/music/scan",post(audiobook_scan::scan_music))
        .route("/api/v1/audiobooks",get(audiobooks::list))
        .route("/api/v1/audiobooks/{id}/chapters",get(audiobooks::chapters))
        .route("/api/v1/audio-covers/{id}",get(media_art::audio))
        .route("/api/v1/audio-tracks/{id}/cover",get(media_art::track))
        .route("/api/v1/audiobooks/scan",post(audiobook_scan::scan))
        .route("/api/v1/audiobooks/{id}/play",post(audiobooks::play))
        .route("/api/v1/me/organizer/listen",post(audiobooks::group::open).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/api/v1/listen/rate",put(audiobooks::set_rate))
        .route("/api/v1/listen/recover",post(audiobooks::recover))
        .route("/api/v1/listen",get(audiobooks::plan).put(audiobooks::save))
        .route("/api/v1/play/audio/{ticket}/{chapter}",get(audiobooks::stream))
        .route("/api/v1/play/audio/{ticket}/{chapter}/guide",get(audiobooks::stream_guide))
        .route("/api/v1/play/audio/{ticket}/{chapter}/art",get(audiobooks::stream_art))
        .route("/video-versions.js",get(||async { javascript(include_str!("../../web/video-versions.js")) }))
        .route("/api/v1/missing-media",get(missing_media::list).put(missing_media::change))
        .route("/api/v1/video-favorites",put(video_versions::favorite))
        .route("/api/v1/video-versions/{id}",put(video_versions::edit).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/api/v1/videos",get(video::list))
        .route("/api/v1/video-rules",get(video_rules::browse).put(video_rules::save).layer(axum::extract::DefaultBodyLimit::max(16384)))
        .route("/api/v1/video-rules/preview",post(video_preview::preview).layer(axum::extract::DefaultBodyLimit::max(16384)))
        .route("/api/v1/video-rules/apply",post(video_preview::apply).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/api/v1/videos/{id}/metadata",get(video_metadata::get).put(video_metadata::save).layer(axum::extract::DefaultBodyLimit::max(49152)))
        .route("/api/v1/videos/scan",get(video_scan::status).post(video_scan::start))
        .route("/api/v1/videos/scan/{id}",delete(video_scan::cancel))
        .route("/api/v1/videos/{id}/play",post(video::play))
        .route("/api/v1/videos/{id}/poster",get(video_poster::get).put(video_poster::edit).delete(video_poster::edit))
        .route("/api/v1/videos/{id}/subtitles",get(video_subtitle::catalog).post(video_subtitle::upload).layer(axum::extract::DefaultBodyLimit::max(subtitle_text::MAX_BYTES)))
        .route("/api/v1/videos/{id}/subtitles/{track}",delete(video_subtitle::remove))
        .route("/api/v1/videos/{id}/subtitle-choice",put(video_subtitle::choose))
        .route("/api/v1/play/video/{ticket}/subtitles/{track}",get(video_subtitle::stream))
        .route("/api/v1/videos/{id}/audio-choice",put(video_audio::choose))
        .route("/api/v1/videos/{id}/progress",put(video::save))
        .route("/api/v1/play/video/{ticket}",get(video_stream::stream))
        .route("/api/v1/health", get(health))
        .route("/api/v1/instance", get(instance))
        .route("/api/v1/auth/status", get(auth::status))
        .route("/api/v1/auth/setup", post(auth::setup))
        .route("/api/v1/auth/register", post(auth::registration::register))
        .route("/api/v1/admin/registration", get(auth::registration::list).patch(auth::registration::configure))
        .route("/api/v1/admin/invites", post(auth::registration::create))
        .route("/api/v1/admin/invites/{id}", delete(auth::registration::disable))
        .route("/api/v1/auth/password", post(auth::password::change))
        .route("/api/v1/admin/users/{id}/password", post(auth::password::reset))
        .route("/api/v1/auth/login", post(auth::login))
        .route("/api/v1/auth/logout", post(auth::logout))
        .route("/api/v1/me", get(auth::me))
        .route("/speech.js",get(||async {javascript(include_str!("../../web/speech.js"))}))
        .route("/api/v1/speech/options",get(speech::options))
        .route("/api/v1/books/{id}/speech",post(speech::synthesize))
        .route("/annotations.js", get(|| async { javascript(include_str!("../../web/annotations.js")) }))
        .route("/notebook.js", get(|| async { javascript(include_str!("../../web/notebook.js")) }))
        .route("/api/v1/books/{id}/narration", post(narration::start))
        .route("/api/v1/narration/passage", post(narration::passage))
        .route("/api/v1/narration/position", put(narration::checkpoint))
        .route("/api/v1/narration/activity", put(narration::time).layer(axum::extract::DefaultBodyLimit::max(8192)))
        .route("/api/v1/me/reading-presets",get(reading_presets::list).put(reading_presets::save).layer(axum::extract::DefaultBodyLimit::max(2048)))
        .route("/api/v1/me/notebook", get(notebook::list))
        .route("/api/v1/me/notebook/books", get(notebook::books))
        .route("/api/v1/me/notebook/export", get(notebook::export))
        .merge(notebook_restore::routes())
        .route("/api/v1/books/{id}/review", get(notebook::get_review).put(notebook::save_review).layer(axum::extract::DefaultBodyLimit::max(262144)))
        .route("/api/v1/me/annotations", get(annotations::list))
        .route("/api/v1/me/annotations/export", get(annotations::export))
        .route("/api/v1/me/annotations/{id}", put(annotations::update).delete(annotations::remove).layer(axum::extract::DefaultBodyLimit::max(131072)))
        .route("/api/v1/books/{id}/annotations", post(annotations::create).layer(axum::extract::DefaultBodyLimit::max(131072)))
        .route("/api/v1/books/{id}/comic/{page}",get(comic::image))
        .route("/api/v1/books/{id}/comic/{page}/thumbnail",get(comic::thumbnail))
        .route("/api/v1/books/{id}/content", get(pdf::content))
        .route("/api/v1/books/{id}/preview", get(pdf::preview))
        .route("/api/v1/books/{id}/pdf/mode", axum::routing::put(pdf::preference))
        .route("/api/v1/settings/media",get(media_settings::get).put(media_settings::update))
        .route("/api/v1/settings/pdf", get(pdf::default_mode).put(pdf::set_default))
        .route("/pdfjs/6.5.438/{*path}", get(pdf::asset))
        .route("/strip-recovery.js",get(||async{javascript(include_str!("../../web/strip-recovery.js"))}))
        .route("/comic-series.js",get(||async{javascript(include_str!("../../web/comic-series.js"))}))
        .route("/issue-browser.js",get(||async{javascript(include_str!("../../web/issue-browser.js"))}))
        .route("/comic-strip.js",get(||async{javascript(include_str!("../../web/comic-strip.js"))}))
        .route("/comic.js",get(||async{javascript(include_str!("../../web/comic.js"))}))
        .route("/comic.css",get(||async{ ([(header::CONTENT_TYPE,"text/css; charset=utf-8")],include_str!("../../web/comic.css")) }))
        .route("/pdf-layout.js", get(|| async {javascript(include_str!("../../web/pdf-layout.js"))}))
        .route("/pdf-figures.js", get(|| async {javascript(include_str!("../../web/pdf-figures.js"))}))
        .route("/pdf-reader.js", get(|| async {javascript(include_str!("../../web/pdf-reader.js"))}))
        .route("/pdf-reader.css", get(|| async { ([(header::CONTENT_TYPE,"text/css; charset=utf-8")],include_str!("../../web/pdf-reader.css")) }))
        .route("/offline/", get(offline::shell))
        .route("/offline/{name}", get(offline::asset))
        .route("/reader-offline-worker.js", get(offline::worker))
        .route("/api/v1/offline/media/positions",post(offline_media::positions))
        .route("/api/v1/offline/media/audio-progress",put(audiobooks::save_download))
        .route("/api/v1/offline/media/audio/{id}",get(audiobooks::download))
        .route("/api/v1/offline/media/audio/{id}/guide",get(audiobooks::download_guide))
        .route("/api/v1/offline/media/videos/{id}/art",get(video_poster::download_art))
        .route("/api/v1/offline/media/audio/{id}/art",get(audiobooks::download_art))
        .route("/api/v1/offline/media",get(offline_media::catalog))
        .route("/api/v1/offline/identity", get(offline::identity))
        .route("/api/v1/books/{id}/offline/pages", post(offline::pages))
        .route("/api/v1/me/bookmarks", get(bookmarks::list))
        .route("/api/v1/me/bookmarks/{id}", delete(bookmarks::remove))
        .route("/api/v1/users", get(auth::members).post(auth::member))
        .route("/api/v1/users/{id}/access",put(auth::access))
        .route("/opds.js",get(||async {javascript(include_str!("../../web/opds.js"))}))
        .route("/api/v1/opds/credentials",get(opds::clients).post(opds::create))
        .route("/api/v1/opds/credentials/{id}",delete(opds::revoke))
        .route("/api/v1/opds/shelf",get(opds::feed::selection))
        .route("/api/v1/opds/shelf/{id}",put(opds::visibility))
        .merge(opds::routes())
        .merge(opds_input::routes())
        .merge(openlist::routes())
        .merge(reading_ai::routes())
        .merge(backup::routes())
        .route("/password.js",get(||async {javascript(include_str!("../../web/password.js"))}))
        .route("/registration.js",get(||async {javascript(include_str!("../../web/registration.js"))}))
        .route("/backups.js",get(||async {javascript(include_str!("../../web/backups.js"))}))
        .route("/opds-input.js",get(||async {javascript(include_str!("../../web/opds-input.js"))}))
        // Large personal shelves can still contain the entire library. Limit
        // compression to negotiated catalog reads, leaving uploads, account
        // responses and media byte ranges untouched.
        .route("/api/v1/books", get(reading_status::list)
            .layer::<_, std::convert::Infallible>(CompressionLayer::new()
                .quality(CompressionLevel::Fastest)
                .compress_when(SizeAbove::new(1024)))
            .post(library::upload))
        .route("/api/v1/comic-series", get(comic_series::list))
        .route("/api/v1/me/comic-jacket", axum::routing::put(comic_series::jacket::save).layer(axum::extract::DefaultBodyLimit::max(16384)))
        .route("/api/v1/books/scan", post(library::scan))
        .route("/api/v1/books/{id}", get(library::detail))
        .route("/api/v1/books/{id}/corrections",get(corrections::list).put(corrections::change))
        .route("/api/v1/books/{id}/corrections/undo",post(corrections::undo))
        .route("/api/v1/books/{id}/txt-layout/preview",post(txt_layout::preview))
        .route("/api/v1/books/{id}/txt-layout",axum::routing::put(txt_layout::apply))
        .route("/api/v1/books/{id}/txt-layout/undo",post(txt_layout::undo))
        .route("/api/v1/books/{id}/search", post(search::search))
        .route("/api/v1/books/{id}/bookmarks", post(bookmarks::save))
        .route("/edition.css", get(offline::edition_style))
        .route("/edition-layout.js", get(|| async { javascript(include_str!("../../web/offline/edition-layout.js")) }))
        .route("/edition-text.js", get(|| async { javascript(include_str!("../../web/offline/edition-text.js")) }))
        .route("/edition.js", get(|| async { javascript(include_str!("../../web/edition.js")) }))
        .route("/api/v1/books/{id}/edition", post(edition::open))
        .route("/api/v1/edition/{ticket}/{*path}", get(edition::resource))
        .route("/api/v1/books/{id}/pages/{num}", get(library::page))
        .route("/api/v1/books/{id}/opened", post(reading_status::opened))
        .route("/api/v1/books/{id}/cover",get(covers::get).put(covers::replace).delete(covers::restore))
        .route("/api/v1/admin/films/lookup",post(film_lookup::search).layer(axum::extract::DefaultBodyLimit::max(2048)))
        .route("/api/v1/admin/books/metadata",get(metadata::batch::candidates))
        .route("/api/v1/admin/books/metadata/preview",post(metadata::batch::preview).layer(axum::extract::DefaultBodyLimit::max(131072)))
        .route("/api/v1/admin/books/metadata/apply",post(metadata::batch::apply).layer(axum::extract::DefaultBodyLimit::max(131072)))
        .route("/api/v1/books/{id}/metadata",get(metadata::get).patch(metadata::edit).layer(axum::extract::DefaultBodyLimit::max(65536)))
        .route("/api/v1/books/{id}/reading-status", get(reading_status::get).put(reading_status::set))
        .route("/api/v1/books/{id}/shelf", put(library::shelf))
        .route("/api/v1/books/{id}/progress", put(progress::save))
        .route("/api/v1/books/{id}/progress/history", get(progress::history))
        .fallback(|| async {
            (
                StatusCode::NOT_FOUND,
                Json(json!({"error": {"code": "NOT_FOUND", "message": "接口或资源不存在"}})),
            )
        })
        .layer(axum::extract::DefaultBodyLimit::max(8192))
        .layer(axum::middleware::map_response(|mut response: axum::response::Response| async {
            let headers=response.headers_mut();
            headers.entry(header::CACHE_CONTROL).or_insert("no-store".parse().unwrap());
            headers.entry(header::CONTENT_SECURITY_POLICY).or_insert("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; font-src 'self' data: blob:; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'".parse().unwrap());
            headers.insert(header::REFERRER_POLICY,"no-referrer".parse().unwrap());
            headers.insert(header::X_CONTENT_TYPE_OPTIONS,"nosniff".parse().unwrap());
            response
        }))
        .with_state(store)
}

async fn health(
    axum::extract::State(store): axum::extract::State<db::Store>,
) -> db::Result<Json<Value>> {
    store
        .work(|db| {
            if db.is_readonly(rusqlite::MAIN_DB)? {
                return Err(db::Error::internal("业务数据库以只读方式打开"));
            }
            db.query_row(
                "SELECT 1 FROM instance_identity WHERE singleton=1",
                [],
                |_| Ok(()),
            )?;
            Ok(())
        })
        .await
        .map_err(|_| {
            db::Error(
                StatusCode::SERVICE_UNAVAILABLE,
                "业务数据库暂不可用，请检查数据挂载及容器日志".into(),
            )
        })?;
    Ok(Json(json!({
        "status": "ok",
        "service": "reader-rs-server",
        "version": env!("CARGO_PKG_VERSION"),
        "stage": "local-library-and-media"
    })))
}

async fn instance(
    axum::extract::State(store): axum::extract::State<db::Store>,
) -> db::Result<Json<Value>> {
    let policy = store.work(|db| auth::registration::policy(db)).await?;
    Ok(Json(json!({
        "registrationMode": policy.registration_mode,
        "registrationOpen": policy.registration_open,
        "invitationRequired": policy.invitation_required,
        "name": "Reader RS",
        "version": env!("CARGO_PKG_VERSION"),
        "apiVersion": 1,
        "desktopInstance": std::env::var("FAMILY_DESKTOP_INSTANCE").ok(),
        "stage": "local-library-and-media",
        "displayName": "家庭影视音乐小说库",
        "message": "本地阅读、观影与收听",
        "features": {
            "authentication": true,
            "reading": true,
            "progressHistory": true,
            "textSearch": true,
            "textSearchVersion": 2,
            "bookmarks": true,
            "annotations": true,
            "epubPublication": true,
            "readAloud": true,
            "media": true,
            "localVideo": true,
            "videoMetadataVersion": 1,
            "localSeriesVersion": 1,
            "videoDirectoryRulesVersion": 3,
            "activityVersion": 1,
            "nasActivityVersion": 1,
            "readingAssistVersion": 3,
            "mediaClassificationVersion": 1,
            "notebookVersion": 1,
            "notebookRestoreVersion": 1,
            "audiobookVersion": 1,
            "audioRecoveryVersion": 1,
            "audioControlsVersion": 1,
            "opdsCatalogVersion": 1,
            "opdsSourcesVersion": 1,
            "webdavBackupsVersion": 1,
            "registrationVersion": 1,
            "passwordChangeVersion": 1,
            "musicLibraryVersion": 1,
            "networkVideo": false,
            "resumableVideoUploads": true,
            "uploads": true,
            "networkSources": false,
            "watchHistoryVersion": 1,
            "localAc3Version": u8::from(matroska_tracks::supported() && video_worker::Worker::Remux.available()),
            "localAudioTrackVersion": u8::from(matroska_tracks::supported()),
            "embeddedSubtitlesVersion": u8::from(matroska_tracks::supported()),
            "localSubtitlesVersion": 1,
            "videoVersionGroups": true,
            "videoFavorites": true,
            "missingMedia": true,
            "offlineMedia": true,
            "familySearchVersion": 1,
            "localVideoTranscodeVersion": u8::from(matroska_tracks::supported() && video_worker::Worker::Remux.available()),
            "localMkvRemuxVersion": u8::from(matroska_tracks::supported() && video_worker::Worker::Remux.available()),
            "readerNavigationVersion": 1,
            "deviceSessionVersion": 1,
            "offline": true,
            "offlineTextVersion": 1,
            "offlineEditionVersion": 3,
            "illustratedEpubVersion": 2,
            "kindlePublicationVersion": 1,
            "embeddedFontVersion": 1,
            "pdfVersion": 1,
            "offlinePdfVersion": 1,
            "pdfReflowLayoutVersion": 1,
            "comicVersion": 1,
            "bookUploadVersion":1,
            "libraryBrowseVersion":1,
            "readingStatusVersion":1,
            "bookMetadataVersion":1,
            "batchBookMetadataVersion":1,
            "filmMetadataLookupVersion":1,
            "musicMetadataLookupVersion":1,
            "bookCoverVersion":1,
            "txtLayoutVersion":1,
            "correctionsVersion":1
        }
    })))
}
