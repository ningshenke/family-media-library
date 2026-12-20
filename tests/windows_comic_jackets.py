"""Personal artwork, real previews, catalog moves and a schema-66 rollback copy."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import shutil
import sqlite3
import sys
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_issue_art import volumes

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_216 import rollback


def schema(root, version):
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db:
        assert db.execute("pragma user_version").fetchone() == (version,)
        assert db.execute("pragma integrity_check").fetchall() == [("ok",)]
        assert not db.execute("pragma foreign_key_check").fetchone()


def exercise(root, args):
    folder = volumes(root).parent
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, args.old_host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", dict(login, name="家人"))
        assert not client.call("/books/scan", "POST", timeout=80)["failed"]
        old, = client.call("/comic-series")
        ids = [c["book"] for c in old["chapters"]]
        client.call("/books/"+ids[5]+"/progress", "PUT", dict(page=0, imageY=2500, revision=0))
        schema(root, 66)

    route, gallery = "/me/comic-jacket", "/comic-series?gallery=1"
    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base
        schema(root, 70)
        assert client.call("/comic-series") == [old]
        other = Client(guest.base, guest.call("/auth/login", "POST", dict(login, name="家人"))["token"])
        second = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        group, = client.call(gallery)
        value = dict(group["jacket"], folder=group["folder"], book=ids[3])
        guest.call(route, "PUT", value, status=401)
        other.call(route, "PUT", value, status=409)
        client.call(route, "PUT", dict(value, book="missing"), status=409)
        client.call(route, "PUT", dict(value, folder="other"), status=409)
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("comic_jackets_browser.cjs"))
            assert "jacketsOK" in report.split("### Ran Playwright code")[0]
        saved, = second.call(gallery)
        assert saved["jacket"]["book"] == ids[7]
        assert not other.call(gallery)[0]["jacket"]["book"]
        assert client.call("/comic-series") == [old]
        client.call(route, "PUT", value, status=409)
        incomplete = dict(saved["jacket"], folder=saved["folder"])
        del incomplete["book"]
        client.call(route, "PUT", incomplete, status=422)
        assert second.call(gallery) == [saved]
        for i, book in enumerate(ids):
            data = client.call("/books/"+book)
            assert data["revision"] == int(i == 5)
            if i == 5:
                assert data["imageY"] == 2500 and data["page"] == 0
        print("PASS artwork, two sessions, other member, stale writes and unchanged progress", flush=True)
    copy = root / "rollback"
    rollback(root / "data/reader.sqlite3", copy / "data")
    with windows_host(copy, args.old_host) as (guest, _):
        client.base = guest.base
        assert client.call("/comic-series") == [old]
        schema(copy, 66)
    with windows_host(copy, args.host) as (guest, _):
        client.base = guest.base
        assert client.call(gallery) == [saved]
        schema(copy, 70)
    print("PASS 66 to 70, rollback on separate copy, re-upgrade, artwork retained", flush=True)

    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base

        def rescan():
            assert not client.call("/books/scan", "POST", timeout=80)["failed"]
            return {g["folder"]: g["jacket"] for g in client.call(gallery)}

        moved = folder.rename(folder.with_name("新目录"))
        assert rescan()[moved.name] == saved["jacket"]
        duplicate = moved.with_name("相同内容")
        duplicate.mkdir()
        for n in (1, 8):
            name = f"第{n:03}话.pdf"
            shutil.copyfile(moved / name, duplicate / name)
        ambiguous = rescan()
        assert len(ambiguous) == 2 and all(not item["book"] for item in ambiguous.values())
        (duplicate / "第001话.pdf").rename(duplicate / "附录.pdf")
        shutil.copyfile(moved / "第004话.pdf", duplicate / "第004话.pdf")
        distinct = rescan()
        assert distinct[moved.name] == saved["jacket"] and not distinct[duplicate.name]["book"]
        client.call(route, "PUT", dict(saved["jacket"], folder=moved.name, book=None))
        assert all(not item["jacket"]["book"] for item in client.call(gallery))
        print("PASS rename, duplicate directories, lone copied issue, restore default")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("host", "old-host"):
        parser.add_argument("--"+name, type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
