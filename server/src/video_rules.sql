CREATE TABLE video_directory_rules (
    folder TEXT PRIMARY KEY, rule TEXT NOT NULL
);
CREATE TABLE video_rule_previews (
    token TEXT PRIMARY KEY, session TEXT NOT NULL UNIQUE REFERENCES sessions(digest) ON DELETE CASCADE,
    expires INTEGER NOT NULL, draft TEXT NOT NULL, fingerprint TEXT NOT NULL, selection TEXT
);
CREATE TABLE video_first_recognition (
    video TEXT PRIMARY KEY REFERENCES videos(id)
);
CREATE INDEX video_recognition_episode ON video_recognition(series_key,season,episode);
PRAGMA user_version=36;
