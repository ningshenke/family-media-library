CREATE TABLE suspended_users(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE);
CREATE TRIGGER suspend_sessions AFTER INSERT ON suspended_users
BEGIN
    DELETE FROM sessions WHERE user_id=NEW.user_id;
END;
CREATE TABLE opds_clients(
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    password_digest TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires INTEGER NOT NULL
);
CREATE INDEX opds_by_user ON opds_clients(user_id,expires);
CREATE TABLE opds_hidden(
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    PRIMARY KEY(user_id,book)
);
CREATE VIEW opds_shelf AS
SELECT s.user_id,s.book,s.added_at,h.book IS NULL AS visible,b.format
FROM shelf s JOIN books b ON b.id=s.book
LEFT JOIN opds_hidden h ON h.user_id=s.user_id AND h.book=s.book
WHERE b.format IN ('txt','epub','pdf','cbz','kindle') AND EXISTS(SELECT 1 FROM locations l WHERE l.book=s.book);
CREATE TABLE opds_modified(book TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE, stamp INTEGER NOT NULL);
CREATE TRIGGER opds_title AFTER UPDATE OF title ON books WHEN OLD.title IS NOT NEW.title
BEGIN INSERT INTO opds_modified VALUES(NEW.id,CAST(unixepoch('subsec')*1000 AS INTEGER)) ON CONFLICT(book) DO UPDATE SET stamp=excluded.stamp; END;
CREATE TRIGGER opds_embedded_add AFTER INSERT ON book_embedded
BEGIN INSERT INTO opds_modified VALUES(NEW.book,CAST(unixepoch('subsec')*1000 AS INTEGER)) ON CONFLICT(book) DO UPDATE SET stamp=excluded.stamp; END;
CREATE TRIGGER opds_embedded_edit AFTER UPDATE OF fields ON book_embedded WHEN OLD.fields IS NOT NEW.fields
BEGIN INSERT INTO opds_modified VALUES(NEW.book,CAST(unixepoch('subsec')*1000 AS INTEGER)) ON CONFLICT(book) DO UPDATE SET stamp=excluded.stamp; END;
CREATE TRIGGER opds_metadata_add AFTER INSERT ON book_overrides WHEN NEW.scope=0
BEGIN INSERT INTO opds_modified VALUES(NEW.book,CAST(unixepoch('subsec')*1000 AS INTEGER)) ON CONFLICT(book) DO UPDATE SET stamp=excluded.stamp; END;
CREATE TRIGGER opds_metadata_edit AFTER UPDATE OF fields ON book_overrides WHEN NEW.scope=0 AND OLD.fields IS NOT NEW.fields
BEGIN INSERT INTO opds_modified VALUES(NEW.book,CAST(unixepoch('subsec')*1000 AS INTEGER)) ON CONFLICT(book) DO UPDATE SET stamp=excluded.stamp; END;
CREATE TRIGGER opds_cover_add AFTER INSERT ON book_cover_choices WHEN NEW.scope=0
BEGIN INSERT INTO opds_modified VALUES(NEW.book,CAST(unixepoch('subsec')*1000 AS INTEGER)) ON CONFLICT(book) DO UPDATE SET stamp=excluded.stamp; END;
CREATE TRIGGER opds_cover_edit AFTER UPDATE OF image ON book_cover_choices WHEN NEW.scope=0 AND OLD.image IS NOT NEW.image
BEGIN INSERT INTO opds_modified VALUES(NEW.book,CAST(unixepoch('subsec')*1000 AS INTEGER)) ON CONFLICT(book) DO UPDATE SET stamp=excluded.stamp; END;
PRAGMA user_version=31;
