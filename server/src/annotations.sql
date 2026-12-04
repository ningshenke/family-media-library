CREATE TABLE annotations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    book TEXT NOT NULL REFERENCES books(id),
    page INTEGER NOT NULL CHECK(page >= 0),
    offset INTEGER NOT NULL CHECK(offset >= 0),
    end_offset INTEGER NOT NULL CHECK(end_offset > offset),
    quote TEXT NOT NULL,
    color TEXT NOT NULL CHECK(color IN ('amber','green','blue','pink')),
    note TEXT NOT NULL,
    tags TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE(user_id,book,page,offset,end_offset,quote)
);
CREATE INDEX annotations_personal ON annotations(user_id,id);
CREATE INDEX annotations_page ON annotations(user_id,book,page,id);
PRAGMA user_version=8;
