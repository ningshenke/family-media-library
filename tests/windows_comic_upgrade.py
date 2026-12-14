"""Run the comic suite and a rollback using two trusted Windows Host folders."""
import argparse
from contextlib import closing, contextmanager
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.error import URLError
from zipfile import ZipFile

from comic_series import exercise
from notebook import Client

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_112 import rollback


@contextmanager
def unpacked_pdf(root, host):
    temp = tempfile.TemporaryDirectory(dir=root)
    try:
        with ZipFile(host / "pdf-runtime.zip") as package:
            package.extractall(temp.name)
        yield temp.name
    finally:
        # Test teardown terminates the server abruptly. Windows may keep the
        # native canvas DLL mapped until the preview child sees EOF and exits.
        deadline = time.monotonic() + 5
        while True:
            try:
                temp.cleanup()
                break
            except PermissionError:
                if os.name != "nt" or time.monotonic() >= deadline:
                    raise
                time.sleep(.1)


@contextmanager
def windows_host(root, host, *, setup=False, port=0):
    # Launch only the packaged server. Never start the desktop application,
    # read its profile or let the child bind the household LAN interface.
    host = host.resolve(strict=True)
    binary = (host / "reader-rs-server.exe").resolve(strict=True)
    node = (host / "node.exe").resolve(strict=True)
    env = {k: v for k, v in os.environ.items()
           if not k.upper().startswith(("FAMILY_", "READER_RS_"))}
    for key in ("data", "books", "videos", "music", "audiobooks", "video_cache",
                "kindle_cache", "opds_temp", "backup"):
        folder = root / key
        folder.mkdir(exist_ok=True)
        if key in ("music", "audiobooks"):
            (folder / ".family-inbox").mkdir(exist_ok=True)
        env[key.upper() + "_DIR"] = str(folder)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", port))
        port = sock.getsockname()[1]
    assert port != 5890
    with unpacked_pdf(root, host) as pdf:
        env.update(HOST="127.0.0.1", PORT=str(port), READER_RS_NODE=str(node),
                   READER_RS_PDF_DIR=pdf)
        guest = Client(f"http://127.0.0.1:{port}")
        proc = subprocess.Popen([binary], cwd=root, env=env, stdout=subprocess.DEVNULL)
        try:
            for _ in range(100):
                if proc.poll() is not None:
                    raise RuntimeError(f"Test server exited with {proc.returncode}")
                try:
                    guest.call("/health", timeout=2)
                    break
                except (URLError, ConnectionError):
                    time.sleep(.1)
            else:
                raise RuntimeError("Server startup timed out")
            if setup and not guest.call("/auth/status")["needsSetup"]:
                raise RuntimeError("Expected an empty test instance")
            code = subprocess.check_output(
                [binary, "setup-code"], cwd=root, env=env, text=True
            ).strip() if setup else None
            yield guest, code
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=15)


def check_upgrade(root, args):
    token, group = exercise(root, args, windows_host)
    first, second = ["/books/" + chapter["book"] for chapter in group["chapters"][1:3]]
    with windows_host(root, args.image) as (guest, _):
        user = Client(guest.base, token)
        for path in (first, second):
            revision = user.call(path)["revision"]
            user.call(path + "/progress", "PUT", dict(page=1, revision=revision, imageY=4123))

    backup = root / "old"
    backup.mkdir()
    database = rollback(root / "data" / "reader.sqlite3", backup / "data")
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("PRAGMA user_version").fetchone() == (61,)
    # A rollback uses its own data copy and copies of the same original books.
    shutil.copytree(root / "books", backup / "books")
    with windows_host(backup, args.old_image) as (guest, _):
        user = Client(guest.base, token)
        assert guest.call("/instance")["version"] == "0.112.0"
        old = user.call(first)
        assert old["page"] == 1 and "imageY" not in old
        user.call(first + "/progress", "PUT", dict(page=0, revision=old["revision"]))
    with windows_host(backup, args.image) as (guest, _):
        user = Client(guest.base, token)
        changed, kept = user.call(first), user.call(second)
        assert changed["page"] == 0 and changed["imageY"] is None
        assert kept["page"] == 1 and kept["imageY"] == 4123
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert db.execute("PRAGMA foreign_key_check").fetchone() is None
    print("PASS Windows rollback and re-upgrade retain both old page edits and untouched image anchors")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--old-host", type=Path, required=True, dest="old_image")
    parser.add_argument("--host", type=Path, required=True, dest="image")
    parser.add_argument("--browser", action="store_true")
    with tempfile.TemporaryDirectory() as directory:
        check_upgrade(Path(directory).resolve(), parser.parse_args())
