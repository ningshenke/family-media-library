CREATE TABLE IF NOT EXISTS audio_uploads (
    id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users(id),
    music INTEGER NOT NULL CHECK(music IN (0,1)), folder TEXT NOT NULL, name TEXT NOT NULL,
    size INTEGER NOT NULL CHECK(size>=12), sha256 TEXT NOT NULL,
    received INTEGER NOT NULL DEFAULT 0 CHECK(received>=0 AND received<=size),
    state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','publishing','published','complete'))
);
CREATE UNIQUE INDEX IF NOT EXISTS audio_uploads_destination ON audio_uploads(music,folder COLLATE NOCASE,name COLLATE NOCASE) WHERE state!='complete';
CREATE INDEX IF NOT EXISTS audio_uploads_owner ON audio_uploads(owner,state);
PRAGMA user_version=41;
