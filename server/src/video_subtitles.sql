CREATE TABLE video_subtitle_files (
    video TEXT NOT NULL REFERENCES videos(id), path TEXT NOT NULL,
    track TEXT NOT NULL, label TEXT NOT NULL,
    PRIMARY KEY(video,path)
);
CREATE INDEX video_subtitles_by_track ON video_subtitle_files(video,track);
CREATE TABLE video_subtitle_uploads (
    video TEXT NOT NULL REFERENCES videos(id), track TEXT NOT NULL,
    label TEXT NOT NULL, content BLOB NOT NULL CHECK(length(content)<=4194304),
    PRIMARY KEY(video,track)
);
CREATE TABLE video_subtitle_choices (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    video TEXT NOT NULL REFERENCES videos(id), track TEXT, revision INTEGER NOT NULL,
    PRIMARY KEY(user_id,video)
);
PRAGMA user_version=24;
