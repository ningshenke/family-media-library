CREATE TABLE video_audio_choices (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    video TEXT NOT NULL REFERENCES videos(id),
    stream INTEGER CHECK(stream BETWEEN 0 AND 63),
    revision INTEGER NOT NULL,
    PRIMARY KEY(user_id,video)
);
CREATE TABLE video_audio_tickets (
    ticket TEXT PRIMARY KEY REFERENCES video_tickets(digest) ON DELETE CASCADE,
    stream INTEGER NOT NULL CHECK(stream BETWEEN 0 AND 63)
);
PRAGMA user_version=26;
