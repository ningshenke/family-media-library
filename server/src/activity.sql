CREATE TABLE activity_intervals (
    user_id INTEGER NOT NULL REFERENCES users(id), day INTEGER NOT NULL,
    kind INTEGER NOT NULL CHECK(kind BETWEEN 0 AND 3), work TEXT NOT NULL,
    start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL CHECK(end_ms > start_ms),
    PRIMARY KEY(user_id,day,kind,work,start_ms)
) WITHOUT ROWID;
CREATE INDEX activity_period ON activity_intervals(day,user_id,start_ms);
PRAGMA user_version=39;
