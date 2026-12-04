CREATE TABLE cover_images (
    id TEXT PRIMARY KEY, mime TEXT NOT NULL, original BLOB NOT NULL,
    thumb_mime TEXT NOT NULL, thumb BLOB NOT NULL, thumb_sha TEXT NOT NULL
);
CREATE TABLE book_source_covers (
    book TEXT PRIMARY KEY REFERENCES books(id), image TEXT REFERENCES cover_images(id)
);
CREATE INDEX source_covers_image ON book_source_covers(image);
CREATE TABLE book_cover_choices (
    book TEXT NOT NULL REFERENCES books(id), owner INTEGER REFERENCES users(id),
    scope INTEGER GENERATED ALWAYS AS (coalesce(owner,0)) STORED,
    image TEXT REFERENCES cover_images(id), revision INTEGER NOT NULL CHECK(revision>0),
    UNIQUE(book,scope)
);
CREATE INDEX chosen_covers_image ON book_cover_choices(image);
PRAGMA user_version=16;
