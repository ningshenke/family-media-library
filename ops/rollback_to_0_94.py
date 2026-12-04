"""Create a separate 0.94 database while retaining ordinary notes and model request counts."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 57:
        return copy
    if version != 58:
        raise ValueError("Expected schema 57 or 58")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("PRAGMA secure_delete=ON")
        db.execute("BEGIN IMMEDIATE")
        db.execute("UPDATE reading_ai_calls SET answer=NULL,pending=0 WHERE fingerprint LIKE 'summary:%'")
        db.execute("ALTER TABLE reading_ai_settings DROP COLUMN allow_chapters")
        db.execute("PRAGMA user_version=57")
        db.commit()
        db.execute("VACUUM")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Prepared database did not pass validation")
    return copy


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    print(rollback(args.database, args.new_directory))
