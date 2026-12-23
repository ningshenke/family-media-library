"""Prepare a private 0.112 copy. Retain strip anchors for a later upgrade."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 61:
        return copy
    if version not in (62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73):
        raise ValueError("Expected database schema 61 through 73")
    # Older readers use page and offset. A newer revision automatically
    # supersedes an old image anchor even while running on 0.112.
    with closing(sqlite3.connect(copy)) as db:
        db.execute("SELECT user_id, book, revision, image_y FROM comic_positions LIMIT 0")
        db.execute("PRAGMA user_version=61")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Prepared database did not pass validation")
    return copy


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    print(rollback(args.database, args.new_directory))
