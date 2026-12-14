-- The profile survives a rollback to an older server and a later upgrade.
CREATE TABLE IF NOT EXISTS reading_presets (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    slot TEXT NOT NULL CHECK(slot IN ('day','night','long')),
    revision TEXT NOT NULL CHECK(length(revision)=32),
    layout TEXT NOT NULL CHECK(json_valid(layout)),
    PRIMARY KEY(user_id,slot)
) WITHOUT ROWID;
PRAGMA user_version=65;
