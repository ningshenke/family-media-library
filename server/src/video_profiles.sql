CREATE TABLE IF NOT EXISTS video_playback_profiles (
    ticket TEXT PRIMARY KEY REFERENCES video_tickets(digest) ON DELETE CASCADE,
    profile TEXT NOT NULL CHECK(profile IN ('copy','h264'))
);
PRAGMA user_version=46;
