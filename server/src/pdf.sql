CREATE TABLE pdf_books (
    book TEXT PRIMARY KEY REFERENCES books(id),
    reflow INTEGER NOT NULL CHECK(reflow IN (0,1)),
    outline TEXT NOT NULL
);
CREATE TABLE pdf_preferences (
    user_id INTEGER NOT NULL REFERENCES users(id),
    book TEXT NOT NULL REFERENCES pdf_books(book),
    mode TEXT NOT NULL CHECK(mode IN ('original','reflow')),
    PRIMARY KEY (user_id,book)
);
CREATE TABLE pdf_config (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    mode TEXT NOT NULL CHECK(mode IN ('original','reflow'))
);
INSERT INTO pdf_config VALUES(1,'original');
PRAGMA user_version=10;
