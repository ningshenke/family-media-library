-- Existing clients expect seconds. Track subsecond order without changing
-- either progress record or the saved position. SQLite "now" is stable
-- throughout one statement, including its triggers. Older rows keep seconds.
CREATE TABLE IF NOT EXISTS video_resume_time (
    user_id INTEGER NOT NULL,
    video TEXT NOT NULL,
    saved_ms INTEGER NOT NULL,
    PRIMARY KEY (user_id, video),
    FOREIGN KEY (user_id, video) REFERENCES video_progress(user_id, video) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS video_resume_insert AFTER INSERT ON video_progress
BEGIN
    INSERT INTO video_resume_time VALUES(NEW.user_id, NEW.video, CAST(unixepoch('subsec')*1000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS video_resume_update AFTER UPDATE OF revision ON video_progress
BEGIN
    INSERT INTO video_resume_time VALUES(NEW.user_id, NEW.video, CAST(unixepoch('subsec')*1000 AS INTEGER))
    ON CONFLICT(user_id, video) DO UPDATE SET saved_ms=excluded.saved_ms;
END;

CREATE TABLE IF NOT EXISTS audio_resume_time (
    user_id INTEGER NOT NULL,
    book TEXT NOT NULL,
    saved_ms INTEGER NOT NULL,
    PRIMARY KEY (user_id, book),
    FOREIGN KEY (user_id, book) REFERENCES audio_progress(user_id, book) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS audio_resume_insert AFTER INSERT ON audio_progress
BEGIN
    INSERT INTO audio_resume_time VALUES(NEW.user_id, NEW.book, CAST(unixepoch('subsec')*1000 AS INTEGER));
END;

CREATE TRIGGER IF NOT EXISTS audio_resume_update AFTER UPDATE OF revision ON audio_progress
BEGIN
    INSERT INTO audio_resume_time VALUES(NEW.user_id, NEW.book, CAST(unixepoch('subsec')*1000 AS INTEGER))
    ON CONFLICT(user_id, book) DO UPDATE SET saved_ms=excluded.saved_ms;
END;

PRAGMA user_version=64;
