CREATE TABLE reading_ai_settings(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    revision INTEGER NOT NULL, enabled INTEGER NOT NULL,
    endpoint TEXT NOT NULL, model TEXT NOT NULL, secret TEXT NOT NULL,
    member_limit INTEGER NOT NULL, instance_limit INTEGER NOT NULL
);
INSERT INTO reading_ai_settings VALUES(1,1,0,'','','',20,100);
CREATE TABLE reading_ai_calls(
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL,
    pending INTEGER NOT NULL, answer TEXT
);
CREATE INDEX reading_ai_member_cache ON reading_ai_calls(user_id,fingerprint,created_at);
CREATE INDEX reading_ai_daily ON reading_ai_calls(created_at);
PRAGMA user_version=57;
