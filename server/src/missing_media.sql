CREATE TABLE IF NOT EXISTS archived_media (
    kind TEXT NOT NULL CHECK(kind IN ('videos','music','audiobooks')),
    item TEXT NOT NULL, PRIMARY KEY(kind,item)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS video_last_paths (
    video TEXT PRIMARY KEY REFERENCES videos(id), path TEXT NOT NULL
);
INSERT OR IGNORE INTO video_last_paths SELECT video,min(path) FROM video_files GROUP BY video;

CREATE TRIGGER IF NOT EXISTS available_video_insert AFTER INSERT ON video_files BEGIN
    INSERT INTO video_last_paths VALUES(NEW.video,NEW.path) ON CONFLICT(video)
        DO UPDATE SET path=excluded.path WHERE path<>excluded.path;
    DELETE FROM archived_media WHERE kind='videos' AND item=NEW.video;
END;
CREATE TRIGGER IF NOT EXISTS available_video_update AFTER UPDATE OF path,video ON video_files BEGIN
    INSERT INTO video_last_paths VALUES(NEW.video,NEW.path) ON CONFLICT(video)
        DO UPDATE SET path=excluded.path WHERE path<>excluded.path;
    DELETE FROM archived_media WHERE kind='videos' AND item=NEW.video;
END;
CREATE TRIGGER IF NOT EXISTS available_audio_update AFTER UPDATE OF available ON audio_chapters
WHEN NEW.available=1 BEGIN
    DELETE FROM archived_media WHERE kind=CASE WHEN NEW.is_music THEN 'music' ELSE 'audiobooks' END AND item=NEW.id;
END;
CREATE VIEW IF NOT EXISTS missing_media AS
SELECT 'videos' AS kind,v.id AS item,v.title,coalesce(v.group_title,v.series,'') AS collection,
       coalesce(p.path,'') AS path,v.size
FROM video_editions v LEFT JOIN video_last_paths p ON p.video=v.id
WHERE NOT EXISTS(SELECT 1 FROM video_files f WHERE f.video=v.id)
UNION ALL
SELECT CASE WHEN c.is_music THEN 'music' ELSE 'audiobooks' END,c.id,c.title,b.title,c.path,c.size
FROM audio_chapters c JOIN audio_books b ON b.id=c.book WHERE c.available=0;

PRAGMA user_version=48;
