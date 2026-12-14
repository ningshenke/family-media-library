-- Uploaded artwork belongs to a film, series or standalone content ID.
-- Keep a tombstone revision so an old dialog cannot undo a newer reset.
CREATE TABLE IF NOT EXISTS video_posters (
    work TEXT PRIMARY KEY,
    revision INTEGER NOT NULL CHECK (revision > 0),
    mime TEXT CHECK (mime IN ('image/jpeg','image/png')),
    image BLOB,
    CHECK ((image IS NULL) = (mime IS NULL))
);
CREATE TRIGGER IF NOT EXISTS discard_group_poster AFTER DELETE ON video_version_groups
BEGIN
    DELETE FROM video_posters WHERE work = 'film/' || OLD.id;
END;
PRAGMA user_version=63;
