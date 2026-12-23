"""Keep the saved layouts in a separate copy that 0.167 can open."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 64:
        return copy
    if version not in (65, 66, 67, 68, 69, 70, 71, 72, 73):
        raise ValueError("Expected database schema 64 through 73")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("SELECT user_id,slot,revision,layout FROM reading_presets LIMIT 0")
        db.execute("PRAGMA user_version=64")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Prepared database did not pass validation")
    return copy


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    print(rollback(args.database, args.new_directory))
