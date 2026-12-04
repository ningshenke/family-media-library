"""Prepare a 0.85 database copy, expiring playback tickets that require picture subtitles."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 50:
        return copy
    if version != 51:
        raise ValueError("Expected schema 50 or 51")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("DELETE FROM video_tickets WHERE digest IN (SELECT ticket FROM video_picture_tickets)")
        db.execute("PRAGMA user_version=50")
        db.commit()
    return copy


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database",type=Path)
    parser.add_argument("new_directory",type=Path)
    args=parser.parse_args()
    print(rollback(args.database,args.new_directory))
