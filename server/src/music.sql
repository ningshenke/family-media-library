ALTER TABLE audio_chapters ADD COLUMN is_music INTEGER NOT NULL DEFAULT 0 CHECK(is_music IN(0,1));
DROP INDEX audio_live_path;
CREATE UNIQUE INDEX audio_live_path ON audio_chapters(is_music,path) WHERE available=1;
CREATE TABLE music_albums(
    book TEXT PRIMARY KEY REFERENCES audio_books(id), artist TEXT NOT NULL
);
CREATE TABLE music_tags(
    chapter TEXT PRIMARY KEY REFERENCES audio_chapters(id), tags TEXT NOT NULL CHECK(json_valid(tags))
);
CREATE INDEX music_file_digest ON audio_chapters(digest) WHERE is_music=1;
CREATE TABLE music_starts(
    control TEXT PRIMARY KEY REFERENCES audio_grants(control) ON DELETE CASCADE,
    chapter TEXT NOT NULL REFERENCES audio_chapters(id), revision INTEGER NOT NULL
);
PRAGMA user_version=28;
