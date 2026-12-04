"""Prepare an independent 0.87 database copy while retaining the NAS catalog for re-upgrade."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 52:
        return copy
    if version != 53:
        raise ValueError("Expected schema 52 or 53")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("DELETE FROM nas_tickets")
        db.execute("PRAGMA user_version=52")
        db.commit()
    return copy


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    print(rollback(args.database, args.new_directory))
