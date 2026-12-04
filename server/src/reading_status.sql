ALTER TABLE shelf ADD COLUMN added_at INTEGER;
CREATE TRIGGER shelf_joined_at AFTER INSERT ON shelf WHEN NEW.added_at IS NULL
BEGIN
    UPDATE shelf SET added_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE user_id=NEW.user_id AND book=NEW.book;
END;
ALTER TABLE progress ADD COLUMN updated_at INTEGER;
UPDATE progress SET updated_at=1000*(SELECT saved_at FROM progress_history h
    WHERE h.book=progress.book AND h.user_id=progress.user_id AND h.revision=progress.revision);

CREATE TABLE shelf_marks (
    user_id INTEGER NOT NULL REFERENCES users(id), book TEXT NOT NULL REFERENCES books(id),
    mark TEXT CHECK(mark IN ('want','reading','finished')), revision INTEGER NOT NULL CHECK(revision>0),
    PRIMARY KEY(user_id,book)
);
CREATE TABLE reading_spans (
    book TEXT NOT NULL, page INTEGER NOT NULL, units INTEGER NOT NULL,
    start_units INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(book,page), FOREIGN KEY(book,page) REFERENCES pages(book,number)
);
CREATE TABLE book_last_opened (
    user_id INTEGER NOT NULL REFERENCES users(id), book TEXT NOT NULL REFERENCES books(id),
    opened_at INTEGER NOT NULL, PRIMARY KEY(user_id,book)
);
PRAGMA user_version=14;
