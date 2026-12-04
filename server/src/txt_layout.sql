CREATE TABLE txt_headings (
    book TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    prefix TEXT NOT NULL, page INTEGER NOT NULL, offset INTEGER NOT NULL,
    title TEXT NOT NULL, generated INTEGER NOT NULL,
    PRIMARY KEY(book,prefix,page,offset)
) WITHOUT ROWID;
CREATE TABLE txt_rule_edits (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, prefix TEXT NOT NULL, parent INTEGER, undo INTEGER NOT NULL,
    PRIMARY KEY(user_id,book,revision)
) WITHOUT ROWID;
PRAGMA user_version=17;
