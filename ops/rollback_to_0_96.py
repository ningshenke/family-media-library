"""Make a 0.96 copy without media classification tasks, decisions or the new consent flag."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from backup_database import snapshot


def rollback(source, destination):
    version, _ = snapshot(source, destination)
    copy = destination / "reader.sqlite3"
    if version == 59:
        return copy
    if version not in (60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73):
        raise ValueError("Expected schema 59 through 73")
    with closing(sqlite3.connect(copy)) as db:
        db.execute("PRAGMA secure_delete=ON")
        db.execute("BEGIN IMMEDIATE")
        db.execute("DROP TABLE IF EXISTS audio_pair_decisions")
        db.execute("DROP INDEX IF EXISTS available_audio_digest")
        db.execute("DROP VIEW media_class_labels")
        db.execute("DROP VIEW classification_files")
        for table in ("media_class_items", "media_class_batches", "media_class_jobs", "media_classes"):
            db.execute(f"DROP TABLE {table}")
        db.execute("ALTER TABLE reading_ai_settings DROP COLUMN allow_media")
        db.execute("PRAGMA user_version=59")
        db.commit()
        db.execute("VACUUM")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Prepared database did not pass validation")
    return copy


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    print(rollback(args.database, args.new_directory))
