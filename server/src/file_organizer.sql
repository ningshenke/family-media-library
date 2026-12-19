-- Personal organization refers to catalog identities, never path strings.
-- An unavailable item can return after a rescan, so keep its memberships.
CREATE TABLE IF NOT EXISTS organizer_settings(
    owner INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    layout TEXT NOT NULL DEFAULT 'grid' CHECK(layout IN ('grid','list','details')),
    revision TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS organizer_groups(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(category IN ('tag','folder')),
    name TEXT NOT NULL COLLATE NOCASE,
    hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1) AND (category='tag' OR hidden=0)),
    UNIQUE(owner,category,name),
    UNIQUE(owner,id)
);
CREATE TABLE IF NOT EXISTS organizer_members(
    owner INTEGER NOT NULL,
    group_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    item TEXT NOT NULL,
    PRIMARY KEY(owner,group_id,kind,item),
    FOREIGN KEY(owner,group_id) REFERENCES organizer_groups(owner,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS organizer_by_item ON organizer_members(owner,kind,item,group_id);
CREATE TABLE IF NOT EXISTS organizer_hidden(
    owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    item TEXT NOT NULL,
    PRIMARY KEY(owner,kind,item)
);
CREATE VIEW IF NOT EXISTS organizer_omitted AS
    SELECT owner,kind,item FROM organizer_hidden
    UNION ALL SELECT m.owner,m.kind,m.item FROM organizer_groups g JOIN organizer_members m
        ON m.owner=g.owner AND m.group_id=g.id WHERE g.hidden=1;
PRAGMA user_version=68;
