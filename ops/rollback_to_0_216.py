"""Keep the personal comic covers in a separate copy that 0.216 can open."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 66:
        return copy
    if version not in (67, 68, 69, 70, 71, 72, 73):
        raise ValueError("Expected database schema 66 through 73")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("SELECT user_id,folder,book,companion,revision FROM comic_jackets LIMIT 0")
        db.execute("PRAGMA user_version=66")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Prepared database did not pass validation")
    return copy


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    print(rollback(args.database, args.new_directory))
