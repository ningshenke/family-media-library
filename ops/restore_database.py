"""Restore a verified standalone SQLite backup into a new Reader RS data directory."""
import argparse
from contextlib import closing
import hashlib
import os
from pathlib import Path
import re
import sqlite3


def restore(source: Path, destination: Path, expected: str, owner=None):
    if not re.fullmatch(r"[0-9a-fA-F]{64}", expected):
        raise ValueError("Expected the 64 hexadecimal characters of the backup SHA-256")
    if owner is not None and not hasattr(os, "chown"):
        raise ValueError("Set the container owner inside a Linux helper container")
    source = source.resolve(strict=True)
    destination.mkdir(mode=0o700, exist_ok=False)
    partial = destination / "reader.sqlite3.partial"
    result = destination / "reader.sqlite3"
    try:
        digest = hashlib.sha256()
        with source.open("rb") as original, partial.open("xb") as restored:
            for chunk in iter(lambda: original.read(1024 * 1024), b""):
                digest.update(chunk)
                restored.write(chunk)
            restored.flush()
            os.fsync(restored.fileno())
        if digest.hexdigest() != expected.lower():
            raise ValueError("Backup SHA-256 does not match")
        with closing(sqlite3.connect(partial.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("Restored SQLite integrity check failed")
            if db.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("Restored SQLite contains a broken foreign key")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").fetchone():
                raise ValueError("Missing Reader RS accounts table")
        partial.chmod(0o600)
        if owner is not None:
            os.chown(partial, *owner)
            os.chown(destination, *owner)
        partial.rename(result)
        return version
    except BaseException:
        partial.unlink(missing_ok=True)
        destination.rmdir()
        raise


def numeric_owner(value):
    if not re.fullmatch(r"[0-9]+:[0-9]+", value):
        raise argparse.ArgumentTypeError("Use a numeric UID:GID")
    return tuple(map(int, value.split(":")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("new_directory", type=Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--owner", type=numeric_owner, help="Linux owner for the restored file and directory")
    args = parser.parse_args()
    version = restore(args.snapshot, args.new_directory, args.sha256, args.owner)
    print(f"schema={version} sha256={args.sha256.lower()} file={args.new_directory / 'reader.sqlite3'}")
