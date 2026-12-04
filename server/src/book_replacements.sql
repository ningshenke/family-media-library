CREATE TABLE IF NOT EXISTS book_replacement_receipts (
    token TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES books(id),
    target TEXT NOT NULL REFERENCES books(id), old_path TEXT NOT NULL, new_path TEXT NOT NULL,
    source_hash TEXT NOT NULL, archive_job TEXT, summary TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TABLE IF NOT EXISTS book_replacement_rows (
    source TEXT NOT NULL REFERENCES books(id),target TEXT NOT NULL REFERENCES books(id),
    kind TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), source_key INTEGER NOT NULL,
    receipt TEXT NOT NULL REFERENCES book_replacement_receipts(token),
    PRIMARY KEY(source,target,kind,user_id,source_key)
) WITHOUT ROWID;
PRAGMA user_version=45;
