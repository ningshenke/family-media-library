CREATE TABLE watch_history (
    user_id INTEGER NOT NULL,
    video TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    playlist TEXT,
    playlist_title TEXT,
    page_offset INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, video),
    UNIQUE (user_id, sequence),
    FOREIGN KEY (user_id, video) REFERENCES video_progress(user_id, video) ON DELETE CASCADE
);
INSERT INTO watch_history(user_id,video,sequence)
SELECT user_id,video,row_number() OVER (PARTITION BY user_id ORDER BY updated_at,rowid) FROM video_progress;

CREATE TABLE peer_video_titles (
    video TEXT PRIMARY KEY REFERENCES video_items(id) ON DELETE CASCADE,
    title TEXT NOT NULL
);
PRAGMA user_version=27;
