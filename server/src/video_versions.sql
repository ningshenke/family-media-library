CREATE TABLE IF NOT EXISTS video_version_groups (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0)
);
CREATE TABLE IF NOT EXISTS video_version_members (
    video TEXT PRIMARY KEY REFERENCES videos(id),
    group_id TEXT NOT NULL REFERENCES video_version_groups(id) ON DELETE CASCADE,
    label TEXT NOT NULL, position INTEGER NOT NULL CHECK(position>=0),
    UNIQUE(group_id,position)
);
CREATE TABLE IF NOT EXISTS video_favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    video TEXT NOT NULL REFERENCES videos(id), PRIMARY KEY(user_id,video)
);
CREATE TABLE IF NOT EXISTS video_series_favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    series TEXT NOT NULL, PRIMARY KEY(user_id,series)
);
CREATE VIEW IF NOT EXISTS video_editions AS
SELECT v.*,g.id AS group_id,g.title AS group_title,g.revision AS group_revision,m.position,m.label
FROM video_catalog v LEFT JOIN video_version_members m ON m.video=v.id
LEFT JOIN video_version_groups g ON g.id=m.group_id;
PRAGMA user_version=47;
