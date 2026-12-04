CREATE TABLE users (
    id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, password TEXT NOT NULL,
    admin INTEGER NOT NULL CHECK(admin IN (0,1))
);
CREATE TABLE setup (id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE sessions (digest TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT NOT NULL, format TEXT NOT NULL, pages INTEGER NOT NULL);
CREATE TABLE locations (path TEXT PRIMARY KEY, book TEXT NOT NULL REFERENCES books(id));
CREATE INDEX locations_book ON locations(book);
CREATE TABLE pages (book TEXT NOT NULL REFERENCES books(id), number INTEGER NOT NULL, heading TEXT, body TEXT NOT NULL, PRIMARY KEY(book, number));
CREATE TABLE shelf (user_id INTEGER NOT NULL REFERENCES users(id), book TEXT NOT NULL REFERENCES books(id), PRIMARY KEY(user_id, book));
CREATE TABLE progress (user_id INTEGER NOT NULL REFERENCES users(id), book TEXT NOT NULL REFERENCES books(id), page INTEGER NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(user_id, book));
PRAGMA user_version=1;
