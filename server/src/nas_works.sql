CREATE TABLE IF NOT EXISTS nas_works (
    id TEXT PRIMARY KEY,
    library TEXT NOT NULL REFERENCES nas_libraries(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('film','series','album','audiobook')),
    title TEXT NOT NULL, folder TEXT NOT NULL,
    audio_kind TEXT CHECK(audio_kind IN ('album','audiobook'))
);
CREATE INDEX IF NOT EXISTS nas_works_library ON nas_works(library,title);
CREATE TABLE IF NOT EXISTS nas_work_items (
    file TEXT PRIMARY KEY REFERENCES nas_files(id) ON DELETE CASCADE,
    work TEXT NOT NULL REFERENCES nas_works(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL, season INTEGER, episode INTEGER,
    UNIQUE(work,ordinal)
);
CREATE TABLE IF NOT EXISTS nas_work_favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    work TEXT NOT NULL REFERENCES nas_works(id) ON DELETE CASCADE,
    PRIMARY KEY(user_id,work)
);
CREATE TABLE IF NOT EXISTS nas_play_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    file TEXT NOT NULL REFERENCES nas_files(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, finished INTEGER NOT NULL,
    UNIQUE(user_id,file)
);
CREATE TRIGGER IF NOT EXISTS nas_play_insert AFTER INSERT ON nas_progress BEGIN
    DELETE FROM nas_play_events WHERE user_id=NEW.user_id AND file=NEW.file;
    INSERT INTO nas_play_events(file,user_id,revision,finished) VALUES(NEW.file,NEW.user_id,NEW.revision,0);
END;
CREATE TRIGGER IF NOT EXISTS nas_play_update AFTER UPDATE ON nas_progress BEGIN
    DELETE FROM nas_play_events WHERE user_id=NEW.user_id AND file=NEW.file;
    INSERT INTO nas_play_events(file,user_id,revision,finished) VALUES(NEW.file,NEW.user_id,NEW.revision,0);
END;
PRAGMA user_version=54;
