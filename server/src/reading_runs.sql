-- Only the last deliberately started organizer list. Clearing it leaves a
-- revision so that another device cannot silently resurrect a discarded list.
CREATE TABLE IF NOT EXISTS reading_runs(
    owner INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    revision TEXT NOT NULL,
    checkpoint TEXT CHECK(checkpoint IS NULL OR json_valid(checkpoint))
);
PRAGMA user_version=71;
