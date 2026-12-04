ALTER TABLE book_upload_settings ADD COLUMN auto_shelf INTEGER NOT NULL DEFAULT 0 CHECK(auto_shelf IN (0,1));

-- Existing shelves are untouched when an administrator changes the preference.
CREATE TRIGGER shelf_new_local_book AFTER INSERT ON books
WHEN NEW.format <> 'network' AND (SELECT auto_shelf FROM book_upload_settings WHERE singleton=1)
BEGIN
    INSERT INTO shelf(user_id,book) SELECT id,NEW.id FROM users;
END;
CREATE TRIGGER shelf_new_account AFTER INSERT ON users
WHEN (SELECT auto_shelf FROM book_upload_settings WHERE singleton=1)
BEGIN
    INSERT INTO shelf(user_id,book) SELECT DISTINCT NEW.id,book FROM locations;
END;
PRAGMA user_version=13;
