ALTER TABLE reading_ai_settings ADD COLUMN allow_media INTEGER NOT NULL DEFAULT 0 CHECK(allow_media IN(0,1));

CREATE TABLE media_classes(
    kind TEXT NOT NULL, item TEXT NOT NULL, digest TEXT NOT NULL, category TEXT NOT NULL,
    revision INTEGER NOT NULL, PRIMARY KEY(kind,item,digest)
);
CREATE VIEW media_class_labels AS
    SELECT kind,item,digest,CASE category WHEN 'movie' THEN '电影' WHEN 'series' THEN '剧集'
    WHEN 'music' THEN '音乐' WHEN 'audiobook' THEN '有声书' ELSE '其他' END AS label FROM media_classes;
CREATE VIEW classification_files AS
    SELECT 'videos' AS kind,path,video AS item,video AS digest FROM video_files
    UNION ALL SELECT CASE WHEN is_music THEN 'music' ELSE 'audiobooks' END,path,id,digest
    FROM audio_chapters WHERE available;
CREATE TABLE media_class_jobs(
    id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, folder TEXT NOT NULL, origin TEXT NOT NULL, model TEXT NOT NULL,
    config_revision INTEGER NOT NULL, created INTEGER NOT NULL DEFAULT(unixepoch()), next_path TEXT
);
CREATE TABLE media_class_batches(
    job INTEGER NOT NULL REFERENCES media_class_jobs(id) ON DELETE CASCADE, batch INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'ready', attempt INTEGER NOT NULL DEFAULT 0,
    started INTEGER NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT '', raw TEXT,
    PRIMARY KEY(job,batch)
);
CREATE TABLE media_class_items(
    job INTEGER NOT NULL, batch INTEGER NOT NULL, path TEXT NOT NULL, item TEXT NOT NULL, digest TEXT NOT NULL,
    prior_revision INTEGER NOT NULL, suggestion TEXT, decision TEXT,
    PRIMARY KEY(job,path), FOREIGN KEY(job,batch) REFERENCES media_class_batches(job,batch) ON DELETE CASCADE
);
PRAGMA user_version=60;
