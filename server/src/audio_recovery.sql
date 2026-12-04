CREATE TABLE audio_recovery(
    id TEXT PRIMARY KEY,
    control TEXT NOT NULL UNIQUE,
    session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    book TEXT NOT NULL REFERENCES audio_books(id),
    revision INTEGER,
    restored INTEGER NOT NULL CHECK(restored IN (0,1)),
    expires INTEGER NOT NULL
);
CREATE INDEX audio_recovery_session ON audio_recovery(session_digest);
CREATE INDEX audio_recovery_expiry ON audio_recovery(expires);
PRAGMA user_version=29;
