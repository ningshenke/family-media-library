CREATE TABLE media_settings (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    embedded_subtitles INTEGER NOT NULL CHECK(embedded_subtitles IN(0,1))
);
INSERT INTO media_settings(singleton,embedded_subtitles) VALUES(1,1);
PRAGMA user_version=25;
