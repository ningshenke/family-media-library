ALTER TABLE reading_ai_settings ADD COLUMN allow_chapters INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version=58;
