CREATE TABLE nas_listening (
    id TEXT PRIMARY KEY,
    control TEXT NOT NULL UNIQUE,
    stream TEXT NOT NULL UNIQUE,
    session TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    work TEXT NOT NULL REFERENCES nas_works(id) ON DELETE CASCADE,
    selected TEXT NOT NULL REFERENCES nas_files(id),
    library_revision INTEGER NOT NULL,
    cursor INTEGER NOT NULL,
    previous_cursor INTEGER,
    duration INTEGER NOT NULL DEFAULT 0,
    auto_next INTEGER NOT NULL,
    valid_until INTEGER NOT NULL,
    recover_until INTEGER NOT NULL
);
CREATE INDEX nas_listening_session ON nas_listening(session);
PRAGMA user_version=56;
