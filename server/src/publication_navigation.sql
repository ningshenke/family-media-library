CREATE TABLE publication_navigation(
    book TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
    entries TEXT NOT NULL
);
PRAGMA user_version=59;
