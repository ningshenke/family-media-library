CREATE TABLE instance_identity (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    value TEXT NOT NULL UNIQUE
);
INSERT INTO instance_identity VALUES(1,lower(hex(randomblob(16))));
PRAGMA user_version=9;
