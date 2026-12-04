CREATE TABLE audio_books(id TEXT PRIMARY KEY, folder TEXT NOT NULL, title TEXT NOT NULL);
CREATE TABLE audio_chapters(
    id TEXT PRIMARY KEY, book TEXT NOT NULL REFERENCES audio_books(id), digest TEXT NOT NULL,
    path TEXT NOT NULL, title TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>0),
    mtime_ns INTEGER NOT NULL, ordinal INTEGER NOT NULL, available INTEGER NOT NULL CHECK(available IN (0,1)),
    UNIQUE(book,id)
);
CREATE UNIQUE INDEX audio_live_path ON audio_chapters(path) WHERE available=1;
CREATE INDEX audio_book_order ON audio_chapters(book,available,ordinal);
CREATE TABLE audio_progress(
    user_id INTEGER NOT NULL REFERENCES users(id), book TEXT NOT NULL, chapter TEXT NOT NULL,
    position_ms INTEGER NOT NULL CHECK(position_ms>=0), duration_ms INTEGER NOT NULL CHECK(duration_ms>=position_ms),
    revision INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY(user_id,book), FOREIGN KEY(book,chapter) REFERENCES audio_chapters(book,id)
);
CREATE TABLE audio_grants(
    control TEXT PRIMARY KEY, stream TEXT UNIQUE NOT NULL, session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    book TEXT NOT NULL REFERENCES audio_books(id), expires INTEGER NOT NULL
);
CREATE INDEX audio_grants_session ON audio_grants(session_digest);
PRAGMA user_version=21;
