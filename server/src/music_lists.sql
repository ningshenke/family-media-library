CREATE TABLE IF NOT EXISTS music_lists(
    owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
    tracks TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tracks)),
    mode TEXT NOT NULL DEFAULT 'order' CHECK(mode IN ('order','shuffle','one','all')),
    shuffled TEXT CHECK(shuffled IS NULL OR json_valid(shuffled)),
    PRIMARY KEY(owner,id)
);
CREATE TABLE IF NOT EXISTS queue_positions(
    owner INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    chapter TEXT REFERENCES audio_chapters(id), position_ms INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL, revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS queue_grants(
    control TEXT PRIMARY KEY, stream TEXT UNIQUE NOT NULL, recovery TEXT UNIQUE NOT NULL,
    session TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    expires INTEGER NOT NULL, recover_until INTEGER NOT NULL, last_revision INTEGER
);
CREATE INDEX IF NOT EXISTS queue_grant_session ON queue_grants(session);
PRAGMA user_version=42;
