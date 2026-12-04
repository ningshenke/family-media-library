CREATE TABLE opds_sources(
    id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, origins TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE opds_logins(
    source TEXT NOT NULL REFERENCES opds_sources(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL, password TEXT NOT NULL, generation TEXT NOT NULL,
    PRIMARY KEY(source,user_id)
);
-- Defer the book FK so automatic shelving can see private ownership before indexing a new book.
CREATE TABLE opds_owners(
    book TEXT NOT NULL REFERENCES books(id) DEFERRABLE INITIALLY DEFERRED,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY(book,user_id)
);
CREATE VIEW shared_locations AS SELECT * FROM locations WHERE path NOT GLOB '.reader-acquired/*';
CREATE VIEW book_access AS
    SELECT book,0 AS owner FROM shared_locations
    UNION ALL SELECT book,0 FROM network_books
    UNION ALL SELECT o.book,o.user_id FROM opds_owners o
        WHERE EXISTS(SELECT 1 FROM locations l WHERE l.book=o.book AND l.path GLOB '.reader-acquired/*');
DROP TRIGGER shelf_new_local_book;
CREATE TRIGGER shelf_new_local_book AFTER INSERT ON books
WHEN NEW.format <> 'network' AND NOT EXISTS(SELECT 1 FROM opds_owners WHERE book=NEW.id)
AND (SELECT auto_shelf FROM book_upload_settings WHERE singleton=1)
BEGIN INSERT INTO shelf(user_id,book) SELECT id,NEW.id FROM users; END;
DROP TRIGGER shelf_new_account;
CREATE TRIGGER shelf_new_account AFTER INSERT ON users
WHEN (SELECT auto_shelf FROM book_upload_settings WHERE singleton=1)
BEGIN INSERT INTO shelf(user_id,book) SELECT DISTINCT NEW.id,book FROM shared_locations; END;
DROP VIEW opds_shelf;
CREATE VIEW opds_shelf AS
SELECT s.user_id,s.book,s.added_at,h.book IS NULL AS visible,b.format
FROM shelf s JOIN books b ON b.id=s.book
LEFT JOIN opds_hidden h ON h.user_id=s.user_id AND h.book=s.book
WHERE b.format IN ('txt','epub','pdf','cbz','kindle')
AND EXISTS(SELECT 1 FROM book_access a WHERE a.book=s.book AND a.owner IN(0,s.user_id));
PRAGMA user_version=32;
