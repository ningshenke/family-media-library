CREATE TABLE network_sources(id TEXT PRIMARY KEY, name TEXT NOT NULL, definition TEXT NOT NULL, enabled INTEGER NOT NULL, revision INTEGER NOT NULL);
CREATE TABLE network_hits(id TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES network_sources(id), url TEXT NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL, seen INTEGER NOT NULL);
CREATE INDEX hits_expiry ON network_hits(seen);
CREATE TABLE network_books(book TEXT PRIMARY KEY REFERENCES books(id), source TEXT NOT NULL REFERENCES network_sources(id), url TEXT NOT NULL, intro TEXT NOT NULL, generation INTEGER NOT NULL);
CREATE TABLE network_chapters(book TEXT NOT NULL REFERENCES network_books(book), slot INTEGER NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL, ordering INTEGER, PRIMARY KEY(book,slot), UNIQUE(book,url));
CREATE INDEX chapters_order ON network_chapters(book,ordering);
CREATE VIEW readable_books AS SELECT book FROM locations UNION ALL SELECT book FROM network_books;
PRAGMA user_version=6;
