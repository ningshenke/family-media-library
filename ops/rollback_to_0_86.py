"""Prepare a 0.86 database copy, expiring playback tickets that require ASS rendering."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 51:
        return copy
    if version != 52:
        raise ValueError("Expected schema 51 or 52")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("DELETE FROM video_tickets WHERE digest IN (SELECT ticket FROM video_ass_tickets)")
        for saved, table, name in (("ass_saved_uploads","video_subtitle_uploads","label"),
                                   ("ass_saved_files","video_subtitle_files","path"),
                                   ("ass_saved_sidecars","original_sidecars","path")):
            predicate=f"lower(substr({name},-4)) IN ('.ass','.ssa')"
            db.execute(f"CREATE TABLE {saved} AS SELECT * FROM {table} WHERE {predicate}")
            db.execute(f"DELETE FROM {table} WHERE {predicate}")
        db.execute("PRAGMA user_version=51")
        db.commit()
    return copy


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database",type=Path)
    parser.add_argument("new_directory",type=Path)
    args=parser.parse_args()
    print(rollback(args.database,args.new_directory))
