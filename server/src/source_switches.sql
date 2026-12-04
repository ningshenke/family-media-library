CREATE TABLE source_switches (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    ticket TEXT NOT NULL,
    from_book TEXT NOT NULL REFERENCES network_books(book),
    to_book TEXT NOT NULL REFERENCES network_books(book),
    chapter INTEGER NOT NULL,
    sample_hash TEXT NOT NULL,
    at_start INTEGER NOT NULL,
    UNIQUE(user_id,ticket)
);
CREATE INDEX source_switch_previous ON source_switches(user_id,to_book,id DESC);
PRAGMA user_version=23;
