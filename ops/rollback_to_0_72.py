"""Prepare a 0.72 database copy with both editions and all migrated records."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 44:
        return copy
    if version != 45:
        raise ValueError("Expected schema 44 or 45")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("PRAGMA user_version=44")
        db.commit()
    return copy


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database",type=Path)
    parser.add_argument("new_directory",type=Path)
    args=parser.parse_args()
    print(rollback(args.database,args.new_directory))
