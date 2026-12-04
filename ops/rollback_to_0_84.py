"""Prepare a 0.84 database copy retaining 0.85 directory comic operations."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 49:
        return copy
    if version != 50:
        raise ValueError("Expected schema 49 or 50")
    with closing(sqlite3.connect(copy)) as db:
        if db.execute("SELECT 1 FROM comic_group_jobs WHERE state='pending' LIMIT 1").fetchone():
            raise ValueError("Complete or cancel pending directory comic operations on 0.85 before downgrading")
        db.execute("PRAGMA user_version=49")
        db.commit()
    return copy


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database",type=Path)
    parser.add_argument("new_directory",type=Path)
    args=parser.parse_args()
    print(rollback(args.database,args.new_directory))
