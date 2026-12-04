CREATE TABLE IF NOT EXISTS nas_sidecar_files (
    id TEXT PRIMARY KEY,
    library TEXT NOT NULL REFERENCES nas_libraries(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    format TEXT NOT NULL,
    size INTEGER NOT NULL,
    modified TEXT NOT NULL,
    info TEXT
);
CREATE INDEX IF NOT EXISTS nas_sidecar_library ON nas_sidecar_files(library);
CREATE TABLE IF NOT EXISTS nas_sidecar_links (
    file TEXT NOT NULL REFERENCES nas_files(id) ON DELETE CASCADE,
    sidecar TEXT NOT NULL REFERENCES nas_sidecar_files(id) ON DELETE CASCADE,
    PRIMARY KEY(file, sidecar)
);
CREATE INDEX IF NOT EXISTS nas_sidecar_reverse ON nas_sidecar_links(sidecar);
PRAGMA user_version=55;
