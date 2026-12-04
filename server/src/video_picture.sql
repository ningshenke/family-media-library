CREATE TABLE IF NOT EXISTS video_picture_tickets (
    ticket TEXT PRIMARY KEY REFERENCES video_tickets(digest) ON DELETE CASCADE,
    stream INTEGER NOT NULL CHECK(stream >= 0 AND stream < 64)
);
PRAGMA user_version=51;
