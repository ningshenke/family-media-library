CREATE TABLE video_metadata (
    video TEXT PRIMARY KEY REFERENCES videos(id),
    title TEXT,
    year INTEGER CHECK (year BETWEEN 1 AND 9999),
    genre TEXT NOT NULL,
    synopsis TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0)
);
CREATE VIEW video_catalog AS
SELECT v.id, v.title AS original_title, COALESCE(m.title, v.title) AS title,
       v.mime, v.size, m.year, COALESCE(m.genre, '') AS genre
FROM videos v LEFT JOIN video_metadata m ON m.video = v.id;
PRAGMA user_version=34;
