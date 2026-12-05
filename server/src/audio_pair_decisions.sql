-- A relinquished ID keeps its personal records until an administrator pairs it again.
CREATE TABLE IF NOT EXISTS audio_pair_decisions (
    revision INTEGER PRIMARY KEY AUTOINCREMENT,
    chapter TEXT NOT NULL UNIQUE REFERENCES audio_chapters(id) ON DELETE CASCADE,
    chosen INTEGER NOT NULL CHECK(chosen IN (0,1))
);
CREATE INDEX IF NOT EXISTS available_audio_digest ON audio_chapters(digest,is_music,path) WHERE available;
PRAGMA user_version=61;
