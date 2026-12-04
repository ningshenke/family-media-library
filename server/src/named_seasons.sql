ALTER TABLE video_recognition ADD COLUMN season_name TEXT
    CHECK (season_name IS NULL OR (series_key IS NOT NULL AND season=0 AND length(season_name) BETWEEN 1 AND 80));
DROP INDEX video_recognition_episode;
CREATE INDEX video_recognition_episode ON video_recognition(series_key,season,episode,season_name);
DROP VIEW video_catalog;
CREATE VIEW video_catalog AS
SELECT v.id, v.title AS original_title, COALESCE(m.title,r.title,v.title) AS title,
       v.mime,v.size,COALESCE(m.year,r.year) AS year,COALESCE(NULLIF(m.genre,''),r.genre,'') AS genre,
       r.series_key,r.series,r.season,r.episode,COALESCE(r.file_title,v.title) AS file_title,r.folder,r.season_name
FROM videos v LEFT JOIN video_metadata m ON m.video=v.id LEFT JOIN video_recognition r ON r.video=v.id;
PRAGMA user_version=37;
