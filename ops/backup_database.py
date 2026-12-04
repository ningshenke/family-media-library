"""Create a verified SQLite snapshot in a new directory (Python 3.10+, standard library)."""
import argparse
from contextlib import closing
import hashlib
import os
from pathlib import Path
import sqlite3


def snapshot(source: Path, destination: Path) -> tuple[int, str]:
    source = source.resolve(strict=True)
    destination.mkdir(mode=0o700, parents=True, exist_ok=False)
    partial = destination / "reader.sqlite3.partial"
    os.close(os.open(partial, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as original:
        with closing(sqlite3.connect(partial)) as copy:
            original.backup(copy, pages=256)
            if copy.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("Database integrity check failed")
            if copy.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("Database contains a broken foreign key")
            version = copy.execute("PRAGMA user_version").fetchone()[0]
    checksum = hashlib.sha256()
    with partial.open("rb") as image:
        for chunk in iter(lambda: image.read(1024 * 1024), b""):
            checksum.update(chunk)
    partial.rename(destination / "reader.sqlite3")
    return version, checksum.hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    schema, sha256 = snapshot(args.database, args.new_directory)
    print(f"schema={schema} sha256={sha256} file={args.new_directory / 'reader.sqlite3'}")
