"""Prepare a 0.73 database copy with current playback progress."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 45:
        return copy
    if version != 46:
        raise ValueError("Expected schema 45 or 46")
    with closing(sqlite3.connect(copy)) as db:
        # Older services cannot interpret a transcoded ticket. Only these grants expire.
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("DELETE FROM video_tickets WHERE digest IN (SELECT ticket FROM video_playback_profiles)")
        db.execute("PRAGMA user_version=45")
        db.commit()
    return copy


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database",type=Path)
    parser.add_argument("new_directory",type=Path)
    args=parser.parse_args()
    print(rollback(args.database,args.new_directory))
