-- An ordinary virtual folder can supply one member's comic directory.
-- The files and per-book progress never belong to the directory itself.
CREATE TABLE IF NOT EXISTS personal_comics(
    owner INTEGER NOT NULL,
    group_id INTEGER NOT NULL,
    PRIMARY KEY(owner,group_id),
    FOREIGN KEY(owner,group_id) REFERENCES organizer_groups(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS personal_issues(
    owner INTEGER NOT NULL,
    group_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'books' CHECK(kind='books'),
    item TEXT NOT NULL,
    position INTEGER NOT NULL CHECK(position>0),
    PRIMARY KEY(owner,item),
    FOREIGN KEY(owner,group_id) REFERENCES personal_comics(owner,group_id) ON DELETE CASCADE,
    FOREIGN KEY(owner,group_id,kind,item) REFERENCES organizer_members(owner,group_id,kind,item) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS personal_issue_order ON personal_issues(owner,group_id,position);
PRAGMA user_version=70;
