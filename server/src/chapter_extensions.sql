CREATE TABLE chapter_extensions (
    book TEXT NOT NULL,
    page INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    PRIMARY KEY(book, page),
    FOREIGN KEY(book, page) REFERENCES pages(book, number) ON DELETE CASCADE
);
PRAGMA user_version=22;
