-- Keep this independent preference table across a rollback and re-upgrade.
CREATE TABLE IF NOT EXISTS home_layouts (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    revision TEXT NOT NULL CHECK(length(revision)=32),
    layout TEXT NOT NULL CHECK(json_valid(layout))
);
PRAGMA user_version=66;
