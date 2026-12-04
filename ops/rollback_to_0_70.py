"""Prepare a new schema-42 database copy for rollback from 0.71 to 0.70 (Python 3.10+, SQLite 3.35+)."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(database, destination):
    version, _ = snapshot(database, destination)
    copy = destination / "reader.sqlite3"
    if version == 42:
        return copy
    if version != 43:
        raise ValueError("Expected a 0.70 or 0.71 database")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        db.executescript("""
          BEGIN IMMEDIATE;
          CREATE TABLE saved_v43_book_uploads AS SELECT * FROM book_uploads WHERE directory IS NOT NULL;
          CREATE TABLE saved_v43_video_uploads AS SELECT * FROM video_uploads WHERE directory IS NOT NULL;
          CREATE TABLE saved_v43_requests AS SELECT * FROM book_upload_requests WHERE task IN (SELECT id FROM saved_v43_book_uploads);
          DELETE FROM book_uploads WHERE directory IS NOT NULL;
          DELETE FROM video_uploads WHERE directory IS NOT NULL;
          DROP INDEX book_uploads_reserved;
          DROP INDEX video_uploads_pending_name;
          ALTER TABLE book_uploads DROP COLUMN directory;
          ALTER TABLE video_uploads DROP COLUMN directory;
          CREATE UNIQUE INDEX book_uploads_reserved ON book_uploads(folder COLLATE NOCASE) WHERE state IN ('open','publishing');
          CREATE UNIQUE INDEX video_uploads_pending_name ON video_uploads(name COLLATE NOCASE) WHERE state!='complete';
          PRAGMA user_version=42;
        """)
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Rollback copy failed database validation")
        db.commit()
    return copy


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    print(rollback(args.database, args.new_directory))
