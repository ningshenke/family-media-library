"""Prepare a new 0.71 database copy while retaining the 0.72 recycle bin and audio associations."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 43:
        return copy
    if version != 44:
        raise ValueError("Expected schema 43 or 44")
    with closing(sqlite3.connect(copy)) as db:
        if db.execute("SELECT 1 FROM original_jobs WHERE state='pending' LIMIT 1").fetchone():
            raise ValueError("Resolve pending original-file operations in 0.72 before switching to 0.71")
        db.execute("PRAGMA user_version=43")
        db.commit()
    return copy


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database",type=Path)
    parser.add_argument("new_directory",type=Path)
    args=parser.parse_args()
    print(rollback(args.database,args.new_directory))
