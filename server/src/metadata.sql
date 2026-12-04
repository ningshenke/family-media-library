CREATE TABLE book_embedded (
    book TEXT PRIMARY KEY REFERENCES books(id), fields TEXT NOT NULL CHECK(json_type(fields)='object')
);
INSERT INTO book_embedded SELECT n.book,json_object('author',h.author)
FROM network_books n JOIN network_hits h ON h.id=n.book WHERE h.author!='';

CREATE TABLE book_overrides (
    book TEXT NOT NULL REFERENCES books(id), owner INTEGER REFERENCES users(id),
    scope INTEGER GENERATED ALWAYS AS (coalesce(owner,0)) STORED,
    fields TEXT NOT NULL CHECK(json_type(fields)='object'),
    revision INTEGER NOT NULL CHECK(revision>0),
    editor INTEGER NOT NULL REFERENCES users(id), UNIQUE(book,scope)
);
CREATE VIEW book_base AS
SELECT b.*,json_patch(json_object('title',b.title,'description',coalesce(n.intro,'')),
                      coalesce(e.fields,'{}')) AS base
FROM books b LEFT JOIN network_books n ON n.book=b.id LEFT JOIN book_embedded e ON e.book=b.id;
PRAGMA user_version=15;
