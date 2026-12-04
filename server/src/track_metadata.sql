CREATE TABLE IF NOT EXISTS music_corrections (
    chapter TEXT PRIMARY KEY REFERENCES audio_chapters(id) ON DELETE CASCADE,
    fields TEXT NOT NULL CHECK(json_valid(fields)),
    recording TEXT, release TEXT,
    revision INTEGER NOT NULL CHECK(revision > 0)
);

-- Preserve original tags and album membership for file identity and rescans.
CREATE VIEW IF NOT EXISTS audio_display AS
SELECT c.id,c.book,c.mime,c.ordinal,c.available,c.is_music,
       coalesce(json_extract(m.fields,'$.title'),c.title) AS title,
       coalesce(json_extract(m.fields,'$.artist'),json_extract(t.tags,'$.artist'),'') AS artist,
       coalesce(json_extract(m.fields,'$.album'),b.title) AS album,
       coalesce(json_extract(m.fields,'$.date'),'') AS date,
       coalesce(json_extract(t.tags,'$.disc'),0) AS disc,
       coalesce(json_extract(t.tags,'$.track'),0) AS track
FROM audio_chapters c JOIN audio_books b ON b.id=c.book
LEFT JOIN music_tags t ON t.chapter=c.id
LEFT JOIN music_corrections m ON m.chapter=c.id AND c.is_music;

PRAGMA user_version=49;
