"""Prepare a private 0.165 copy retaining subsecond timing for a later upgrade."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 63:
        return copy
    if version not in (64, 65, 66, 67, 68, 69, 70, 71, 72, 73):
        raise ValueError("Expected database schema 63 through 73")
    # The clock tables do not change the shape or units of progress.
    # Keep their triggers in the copy so saves made on 0.165 are dated too.
    with closing(sqlite3.connect(copy)) as db:
        db.execute("SELECT user_id, video, saved_ms FROM video_resume_time LIMIT 0")
        db.execute("SELECT user_id, book, saved_ms FROM audio_resume_time LIMIT 0")
        db.execute("PRAGMA user_version=63")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Prepared database did not pass validation")
    return copy


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    print(rollback(args.database, args.new_directory))
