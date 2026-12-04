CREATE TABLE IF NOT EXISTS video_ass_tickets(
    ticket TEXT PRIMARY KEY REFERENCES video_tickets(digest) ON DELETE CASCADE,
    track TEXT NOT NULL
);
-- On re-upgrade, restore ASS originals hidden from the previous text-only catalog.
CREATE TABLE IF NOT EXISTS ass_saved_uploads AS SELECT * FROM video_subtitle_uploads WHERE 0;
CREATE TABLE IF NOT EXISTS ass_saved_files AS SELECT * FROM video_subtitle_files WHERE 0;
CREATE TABLE IF NOT EXISTS ass_saved_sidecars AS SELECT * FROM original_sidecars WHERE 0;
INSERT OR IGNORE INTO video_subtitle_uploads SELECT s.* FROM ass_saved_uploads s JOIN videos v ON v.id=s.video;
INSERT OR IGNORE INTO video_subtitle_files SELECT s.* FROM ass_saved_files s JOIN videos v ON v.id=s.video;
INSERT OR IGNORE INTO original_sidecars SELECT s.* FROM ass_saved_sidecars s JOIN videos v ON v.id=s.video;
DROP TABLE ass_saved_uploads;
DROP TABLE ass_saved_files;
DROP TABLE ass_saved_sidecars;
PRAGMA user_version=52;
