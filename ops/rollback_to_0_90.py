"""Prepare an independent 0.90 database copy with current playback, accounts and favorites."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 55:
        return copy
    if version != 56:
        raise ValueError("Expected schema 55 or 56")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("DELETE FROM nas_tickets")
        db.execute("DROP TABLE nas_listening")
        db.execute("PRAGMA user_version=55")
        db.commit()
    return copy


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    print(rollback(args.database, args.new_directory))
