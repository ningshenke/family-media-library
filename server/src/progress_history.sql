CREATE TABLE progress_history (
    user_id INTEGER NOT NULL REFERENCES users(id),
    book TEXT NOT NULL REFERENCES books(id),
    page INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    saved_at INTEGER,
    PRIMARY KEY(user_id, book, revision)
);
INSERT INTO progress_history(user_id, book, page, revision, saved_at)
    SELECT user_id, book, page, revision, NULL FROM progress;
PRAGMA user_version=2;
