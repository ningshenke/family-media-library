CREATE TABLE video_recognition (
    video TEXT PRIMARY KEY REFERENCES videos(id),
    file_title TEXT NOT NULL, title TEXT, year INTEGER, genre TEXT, synopsis TEXT,
    series_key TEXT, series TEXT, season INTEGER, episode INTEGER, folder TEXT,
    CHECK ((series_key IS NULL AND series IS NULL AND season IS NULL AND episode IS NULL)
        OR (series_key IS NOT NULL AND series IS NOT NULL AND season IS NOT NULL AND episode IS NOT NULL))
);
DROP VIEW video_catalog;
CREATE VIEW video_catalog AS
SELECT v.id, v.title AS original_title, COALESCE(m.title,r.title,v.title) AS title,
       v.mime,v.size,COALESCE(m.year,r.year) AS year,COALESCE(NULLIF(m.genre,''),r.genre,'') AS genre,
       r.series_key,r.series,r.season,r.episode,COALESCE(r.file_title,v.title) AS file_title,r.folder
FROM videos v LEFT JOIN video_metadata m ON m.video=v.id LEFT JOIN video_recognition r ON r.video=v.id;
PRAGMA user_version=35;
