-- Immutable ordered book identities. Hide/unhide never edits membership.
CREATE TABLE IF NOT EXISTS reading_lists(
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    revision TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    books TEXT NOT NULL CHECK(json_valid(books) AND json_type(books)='array'),
    position INTEGER NOT NULL CHECK(position>=0 AND position<json_array_length(books)),
    UNIQUE(owner,name)
);
PRAGMA user_version=72;
