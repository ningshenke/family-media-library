CREATE TABLE video_items(id TEXT PRIMARY KEY);
INSERT INTO video_items SELECT id FROM videos;
CREATE TRIGGER local_video_identity AFTER INSERT ON videos BEGIN INSERT OR IGNORE INTO video_items VALUES(NEW.id); END;

ALTER TABLE video_progress RENAME TO old_video_progress;
CREATE TABLE video_progress (
  user_id INTEGER NOT NULL REFERENCES users(id), video TEXT NOT NULL REFERENCES video_items(id),
  position_ms INTEGER NOT NULL CHECK(position_ms>=0), duration_ms INTEGER NOT NULL CHECK(duration_ms>=position_ms),
  revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(user_id,video)
);
INSERT INTO video_progress SELECT * FROM old_video_progress;
DROP TABLE old_video_progress;

ALTER TABLE video_tickets RENAME TO old_video_tickets;
CREATE TABLE video_tickets (
  digest TEXT PRIMARY KEY, session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
  video TEXT NOT NULL REFERENCES video_items(id), expires INTEGER NOT NULL
);
INSERT INTO video_tickets SELECT * FROM old_video_tickets;
DROP TABLE old_video_tickets;
CREATE INDEX video_tickets_session ON video_tickets(session_digest);

CREATE TABLE movie_sources(id TEXT PRIMARY KEY, name TEXT NOT NULL, config TEXT NOT NULL, enabled INTEGER NOT NULL, revision INTEGER NOT NULL);
CREATE TABLE movie_shows(id TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES movie_sources(id), title TEXT NOT NULL, description TEXT NOT NULL, ordering INTEGER);
CREATE INDEX movie_shows_source ON movie_shows(source,ordering);
CREATE TABLE movie_episodes(id TEXT PRIMARY KEY REFERENCES video_items(id), show TEXT NOT NULL REFERENCES movie_shows(id), season TEXT NOT NULL, title TEXT NOT NULL, ordering INTEGER);
CREATE INDEX movie_episodes_show ON movie_episodes(show,ordering);
CREATE TABLE movie_lines(episode TEXT NOT NULL REFERENCES movie_episodes(id), id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, url TEXT NOT NULL, ordering INTEGER NOT NULL, PRIMARY KEY(episode,id));
CREATE TABLE movie_streams(ticket TEXT PRIMARY KEY REFERENCES video_tickets(digest) ON DELETE CASCADE, source TEXT NOT NULL REFERENCES movie_sources(id), revision INTEGER NOT NULL, origins TEXT NOT NULL);
CREATE TABLE movie_assets(ticket TEXT NOT NULL REFERENCES movie_streams(ticket) ON DELETE CASCADE, id TEXT NOT NULL, url TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(ticket,id));
PRAGMA user_version=7;
