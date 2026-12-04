CREATE TABLE video_uploads (
    id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    size INTEGER NOT NULL CHECK(size>0),
    sha256 TEXT NOT NULL,
    received INTEGER NOT NULL DEFAULT 0 CHECK(received>=0 AND received<=size),
    state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','publishing','complete'))
);
CREATE UNIQUE INDEX video_uploads_pending_name ON video_uploads(name COLLATE NOCASE)
    WHERE state!='complete';
CREATE INDEX video_uploads_owner ON video_uploads(owner,state);
PRAGMA user_version=5;
