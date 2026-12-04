CREATE TABLE IF NOT EXISTS original_jobs (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, item TEXT NOT NULL, digest TEXT NOT NULL,
    original TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL,
    operation TEXT NOT NULL CHECK(operation IN ('trash','move','restore','purge')),
    state TEXT NOT NULL CHECK(state IN ('pending','trashed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS original_jobs_source ON original_jobs(kind,source) WHERE state='pending';
CREATE TABLE IF NOT EXISTS audio_managed_paths (
    chapter TEXT PRIMARY KEY REFERENCES audio_chapters(id), logical TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS original_sidecars (
    video TEXT NOT NULL REFERENCES videos(id), path TEXT NOT NULL, track TEXT NOT NULL,label TEXT NOT NULL,
    PRIMARY KEY(video,path)
);
PRAGMA user_version=44;
