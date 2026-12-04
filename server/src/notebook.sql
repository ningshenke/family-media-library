CREATE TABLE book_reviews (
    user_id INTEGER NOT NULL REFERENCES users(id),
    book TEXT NOT NULL REFERENCES books(id),
    body TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision > 0),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY(user_id, book)
) WITHOUT ROWID;

CREATE VIEW notebook_entries AS
SELECT user_id,book,id,0 AS source,CASE WHEN note='' THEN 'highlight' ELSE 'note' END AS kind,
       page,offset,end_offset,quote,color,note,tags,revision,created_at,updated_at
FROM annotations
UNION ALL
SELECT user_id,book,id,1,'bookmark',page,offset,NULL,quote,NULL,'','[]',NULL,created_at,created_at
FROM bookmarks;
PRAGMA user_version=40;
