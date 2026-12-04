CREATE TABLE videos (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL CHECK(size>0)
);
CREATE TABLE video_files (
    path TEXT PRIMARY KEY,
    video TEXT NOT NULL REFERENCES videos(id),
    mtime_ns INTEGER NOT NULL
);
CREATE INDEX video_files_video ON video_files(video);
CREATE TABLE video_progress (
    user_id INTEGER NOT NULL REFERENCES users(id),
    video TEXT NOT NULL REFERENCES videos(id),
    position_ms INTEGER NOT NULL CHECK(position_ms>=0),
    duration_ms INTEGER NOT NULL CHECK(duration_ms>=position_ms),
    revision INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(user_id,video)
);
CREATE TABLE video_tickets (
    digest TEXT PRIMARY KEY,
    session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    video TEXT NOT NULL REFERENCES videos(id),
    expires INTEGER NOT NULL
);
CREATE INDEX video_tickets_session ON video_tickets(session_digest);
PRAGMA user_version=4;
