-- The selected book is personal. The second ID can corroborate a folder move.
-- A rollback copy retains this table for the next upgrade.
CREATE TABLE IF NOT EXISTS comic_jackets (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder TEXT NOT NULL,
    book TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    companion TEXT REFERENCES books(id) ON DELETE SET NULL,
    revision TEXT NOT NULL CHECK(length(revision)=32),
    PRIMARY KEY(user_id,folder)
);
PRAGMA user_version=67;
