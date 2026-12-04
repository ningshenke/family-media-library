CREATE TABLE epub_layouts (
    book TEXT PRIMARY KEY REFERENCES books(id),
    page_order TEXT NOT NULL CHECK(json_type(page_order)='array')
);
PRAGMA user_version=19;
