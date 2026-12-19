-- Short-lived, account-bound lists. Store progress in audio_progress, never here.
-- No foreign key to chapters: a scan or a manual repair must not be blocked by
-- an old playback ticket. Each lookup checks the original work and chapter.
CREATE TABLE IF NOT EXISTS listening_runs(
    id INTEGER PRIMARY KEY,
    control TEXT NOT NULL UNIQUE,
    stream TEXT NOT NULL UNIQUE,
    recovery TEXT NOT NULL UNIQUE,
    session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    current_part INTEGER NOT NULL,
    serial INTEGER NOT NULL DEFAULT 0,
    expires INTEGER NOT NULL,
    resume_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS listening_runs_session ON listening_runs(session_digest);
CREATE TABLE IF NOT EXISTS listening_parts(
    run INTEGER NOT NULL REFERENCES listening_runs(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    book TEXT NOT NULL,
    chapter TEXT NOT NULL,
    book_revision INTEGER NOT NULL,
    PRIMARY KEY(run,ordinal),
    UNIQUE(run,chapter)
);
CREATE INDEX IF NOT EXISTS listening_parts_work ON listening_parts(run,book);
PRAGMA user_version=69;
