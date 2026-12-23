-- No row means automatic. A null item means the user wants an icon only.
-- A selected cover follows membership, not a path or a copied image.
CREATE TABLE IF NOT EXISTS organizer_covers(
    owner INTEGER NOT NULL,
    group_id INTEGER NOT NULL,
    kind TEXT,
    item TEXT,
    CHECK ((kind IS NULL) = (item IS NULL)),
    PRIMARY KEY(owner,group_id),
    FOREIGN KEY(owner,group_id) REFERENCES organizer_groups(owner,id) ON DELETE CASCADE,
    FOREIGN KEY(owner,group_id,kind,item) REFERENCES organizer_members(owner,group_id,kind,item) ON DELETE CASCADE
);
PRAGMA user_version=73;
