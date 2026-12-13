-- A fraction of the rendered page height, independent of screen width.
-- A paged or legacy client writes a fresh revision without a strip anchor.
CREATE TABLE IF NOT EXISTS comic_positions (
    user_id INTEGER NOT NULL,
    book TEXT NOT NULL,
    revision INTEGER NOT NULL,
    image_y INTEGER NOT NULL CHECK (image_y >= 0 AND image_y < 10000),
    PRIMARY KEY (user_id, book, revision),
    FOREIGN KEY (user_id, book, revision)
        REFERENCES progress_history(user_id, book, revision) ON DELETE CASCADE
);
PRAGMA user_version=62;
