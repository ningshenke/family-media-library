CREATE TABLE IF NOT EXISTS comic_group_jobs (
    id TEXT PRIMARY KEY, book TEXT NOT NULL REFERENCES books(id), original TEXT NOT NULL,
    source TEXT NOT NULL, target TEXT NOT NULL, operation TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','trashed')),
    published INTEGER NOT NULL DEFAULT 0, files TEXT NOT NULL CHECK(json_valid(files))
);
CREATE TABLE IF NOT EXISTS comic_managed_roots(path TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS comic_return_dirs(
    book TEXT NOT NULL REFERENCES books(id), path TEXT NOT NULL, PRIMARY KEY(book,path)
);
PRAGMA user_version=50;
