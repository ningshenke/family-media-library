"""Prepare a verified database copy that can run on 0.107 and upgrade again."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 60:
        return copy
    if version not in (61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73):
        raise ValueError("Expected database schema 60 through 73")
    # The only addition in schema 61 is an independent table. Keep its decisions
    # for a later upgrade. The old server ignores it and uses the existing paths.
    with closing(sqlite3.connect(copy)) as db:
        with db:
            db.execute("SELECT revision, chapter, chosen FROM audio_pair_decisions LIMIT 0")
            db.execute("PRAGMA user_version=60")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Prepared database did not pass validation")
    return copy


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    print(rollback(args.database, args.new_directory))
