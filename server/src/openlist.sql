CREATE TABLE IF NOT EXISTS nas_libraries (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, base TEXT NOT NULL, root TEXT NOT NULL,
    token TEXT NOT NULL, password TEXT NOT NULL, origins TEXT NOT NULL,
    shared INTEGER NOT NULL, enabled INTEGER NOT NULL, direct INTEGER NOT NULL,
    revision INTEGER NOT NULL, scanned INTEGER
);
CREATE TABLE IF NOT EXISTS nas_members (
    library TEXT NOT NULL REFERENCES nas_libraries(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(library,user_id)
);
CREATE TABLE IF NOT EXISTS nas_files (
    id TEXT PRIMARY KEY, library TEXT NOT NULL REFERENCES nas_libraries(id) ON DELETE CASCADE,
    path TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
    size INTEGER NOT NULL CHECK(size>0), modified TEXT NOT NULL, available INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS nas_live_path ON nas_files(library,path) WHERE available=1;
CREATE TABLE IF NOT EXISTS nas_progress (
    file TEXT NOT NULL REFERENCES nas_files(id), user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position_ms INTEGER NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(file,user_id)
);
CREATE TABLE IF NOT EXISTS nas_tickets (
    digest TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    file TEXT NOT NULL REFERENCES nas_files(id), revision INTEGER NOT NULL, expires INTEGER NOT NULL
);
PRAGMA user_version=53;
