CREATE TABLE comic_pages (
    book TEXT NOT NULL, page INTEGER NOT NULL, file TEXT NOT NULL,
    entry TEXT, mime TEXT NOT NULL, sha256 TEXT NOT NULL,
    PRIMARY KEY(book,page), FOREIGN KEY(book,page) REFERENCES pages(book,number)
);
PRAGMA user_version=11;
