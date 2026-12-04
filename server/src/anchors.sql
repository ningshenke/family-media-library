ALTER TABLE progress ADD COLUMN offset INTEGER NOT NULL DEFAULT 0 CHECK(offset>=0);
ALTER TABLE progress_history ADD COLUMN offset INTEGER NOT NULL DEFAULT 0 CHECK(offset>=0);

CREATE TABLE bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    book TEXT NOT NULL REFERENCES books(id),
    page INTEGER NOT NULL,
    offset INTEGER NOT NULL CHECK(offset>=0),
    quote TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE(user_id,book,page,offset),
    FOREIGN KEY(book,page) REFERENCES pages(book,number)
);
CREATE INDEX bookmarks_owner ON bookmarks(user_id,id);
CREATE INDEX bookmarks_book ON bookmarks(user_id,book,id);
PRAGMA user_version=3;
