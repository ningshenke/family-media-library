CREATE TABLE kindle_renditions (
    book TEXT PRIMARY KEY REFERENCES books(id),
    digest TEXT NOT NULL CHECK(length(digest)=64)
);
PRAGMA user_version=20;
