ALTER TABLE book_uploads ADD COLUMN directory TEXT;
ALTER TABLE video_uploads ADD COLUMN directory TEXT;
DROP INDEX book_uploads_reserved;
DROP INDEX video_uploads_pending_name;
CREATE UNIQUE INDEX book_uploads_reserved ON book_uploads(coalesce(directory, '/') COLLATE NOCASE,folder COLLATE NOCASE) WHERE state IN('open','publishing');
CREATE UNIQUE INDEX video_uploads_pending_name ON video_uploads(coalesce(directory, '/') COLLATE NOCASE,name COLLATE NOCASE) WHERE state!='complete';
-- An isolated downgrade copy parks explicitly targeted transfers while 0.70 is running.
-- Restore them inside this migration's transaction before startup recovery checks staged files.
CREATE TABLE IF NOT EXISTS saved_v43_book_uploads AS SELECT * FROM book_uploads WHERE 0;
CREATE TABLE IF NOT EXISTS saved_v43_video_uploads AS SELECT * FROM video_uploads WHERE 0;
CREATE TABLE IF NOT EXISTS saved_v43_requests AS SELECT * FROM book_upload_requests WHERE 0;
INSERT INTO book_uploads SELECT * FROM saved_v43_book_uploads;
INSERT INTO video_uploads SELECT * FROM saved_v43_video_uploads;
INSERT INTO book_upload_requests SELECT * FROM saved_v43_requests;
DROP TABLE saved_v43_book_uploads;
DROP TABLE saved_v43_video_uploads;
DROP TABLE saved_v43_requests;
PRAGMA user_version=43;
