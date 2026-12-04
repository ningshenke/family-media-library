"""Prepare a 0.76 database copy retaining 0.77 missing media decisions."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 47:
        return copy
    if version != 48:
        raise ValueError("Expected schema 47 or 48")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("PRAGMA user_version=47")
        db.commit()
    return copy


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database",type=Path)
    parser.add_argument("new_directory",type=Path)
    args=parser.parse_args()
    print(rollback(args.database,args.new_directory))
