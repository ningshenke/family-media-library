CREATE TABLE video_filename_fields (
    video TEXT PRIMARY KEY REFERENCES videos(id),
    title TEXT, cleaned TEXT, year INTEGER, edition TEXT, sort_order INTEGER
);
DROP VIEW video_catalog;
CREATE VIEW video_catalog AS
SELECT v.id, v.title AS original_title, COALESCE(m.title,f.title,r.title,f.cleaned,v.title) AS title,
       v.mime,v.size,COALESCE(m.year,f.year,r.year) AS year,COALESCE(NULLIF(m.genre,''),r.genre,'') AS genre,
       r.series_key,r.series,r.season,r.episode,COALESCE(r.file_title,v.title) AS file_title,r.folder,r.season_name,
       f.edition,f.sort_order
FROM videos v LEFT JOIN video_metadata m ON m.video=v.id LEFT JOIN video_recognition r ON r.video=v.id
LEFT JOIN video_filename_fields f ON f.video=v.id;
PRAGMA user_version=38;
