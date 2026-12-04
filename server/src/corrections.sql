CREATE TABLE text_corrections (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    page INTEGER NOT NULL, offset INTEGER NOT NULL,
    end_offset INTEGER NOT NULL CHECK(end_offset>offset), quote TEXT NOT NULL, replacement TEXT NOT NULL,
    PRIMARY KEY(user_id,book,page,offset)
) WITHOUT ROWID;
CREATE TABLE correction_history (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, parent INTEGER, undo INTEGER NOT NULL,
    page INTEGER NOT NULL, offset INTEGER NOT NULL, before_edit TEXT, after_edit TEXT,
    PRIMARY KEY(user_id,book,revision)
) WITHOUT ROWID;
PRAGMA user_version=18;
