"""Resume an explicit ordered selection on another device and after a database upgrade."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import sys
import tempfile

from browser_session import browser_session
from group_reading import prepare, setup
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_organizer_all import change, route
from windows_organizer_pages import ROUTE

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_255_75 import rollback


def schema(root):
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db:
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert not db.execute("PRAGMA foreign_key_check").fetchone()
        return db.execute("PRAGMA user_version").fetchone()[0]


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="member", password=secrets.token_hex(12))
    prepare(root)
    endpoint = ROUTE + "/reading"
    with serve(root, args.old_host or target, setup=True) as (guest, code):
        client, ids, group = setup(guest, code, login)
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        if args.old_host:
            assert "readingRun" not in client.call(route())
    if args.old_host:
        assert schema(root) == 70
    with serve(root, target) as (guest, _):
        client.base = peer.base = guest.base
        device = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        view = dict(page=0, order="title", space="folder", group=group, kind="books")
        page = route(**view)
        data = client.call(page)
        assert data["readingRun"] == dict(revision="", saved=False)
        files = [dict(kind="books", id=ids["小记"+str(i)]) for i in (1, 47, 49)]
        scope = dict(view=view, owner=data["owner"], snapshot=data["snapshot"], items=files, exclude=False)
        payload = dict(owner=data["owner"], revision="", change=dict(op="remember", book=files[1]["id"],
                                                                    scope=scope, index=1))
        guest.call(endpoint, "POST", payload, 401)
        peer.call(endpoint, "POST", payload, 409)
        for mutation, expected in [
                (dict(index=2), 409), (dict(index=999), 409),
                (dict(scope=dict(scope, snapshot="old")), 409),
                (dict(scope=dict(scope, items=files*2)), 400),
                (dict(scope=dict(scope, view=dict(view, space="hidden"))), 400)]:
            client.call(endpoint, "POST", dict(payload, change=dict(payload["change"], **mutation)), expected)
        assert not client.call(page)["readingRun"]["saved"]
        revision = client.call(endpoint, "POST", payload)["revision"]
        assert not peer.call(route())["readingRun"]["saved"]
        device.call(endpoint, "POST", payload, 409)
        load = dict(owner=data["owner"], revision=revision, change=dict(op="resume"))
        forget = dict(load, change=dict(op="forget"))
        peer.call(endpoint, "POST", load, 409)
        first = device.call(endpoint, "POST", load)
        assert first["start"] == 1 and first["total"] == 3 and first["title"] == "小记47"
        assert first["label"] == "随身读" and first["row"] == 46
        # Changes outside the chosen books may move rows, never the reading index.
        unrelated = [dict(kind="books", id=ids["小记2"])]
        for refs, hidden in [(unrelated, True), (files[:1], True), (files[:1], False),
                             (files[1:2], True), (files[1:2], False), (unrelated, False)]:
            change(client, page, client.call(page), op="hide", hidden=hidden, files=refs)
            restored = device.call(endpoint, "POST", load)
            if hidden and refs != unrelated:
                assert restored is None
            else:
                assert restored["title"] == "小记47" and restored["start"] == 1
                assert restored["row"] == (46 if not hidden and refs == unrelated else 45)
                assert restored["scope"]["snapshot"] == device.call(page)["snapshot"]
        assert client.call(endpoint, "POST", forget)["saved"] is False
        device.call(endpoint, "POST", load, 409)
        device.call(endpoint, "POST", payload, 409)
        client.call(endpoint, "POST", dict(payload, revision=revision), 409)
        assert not client.call(page)["readingRun"]["saved"]

        # Select all except one, then change the sequence after the anchor.
        # Checking just the current index would reopen a different list.
        all_but_one = dict(scope, exclude=True, items=unrelated)
        request = dict(payload, revision=client.call(page)["readingRun"]["revision"],
                       change=dict(op="remember", scope=all_but_one, index=0, book=files[0]["id"]))
        latest = client.call(endpoint, "POST", request)
        load["revision"] = latest["revision"]
        assert device.call(endpoint, "POST", load)["total"] == 49
        for add in (False, True):
            change(client, page, client.call(page), op="membership", group=group, add=add, files=files[-1:])
            restored = device.call(endpoint, "POST", load)
            if add:
                assert restored["total"] == 49 and restored["scope"]["items"] == unrelated
            else:
                assert restored is None
        client.call(endpoint, "POST", dict(forget, revision=latest["revision"]))
        print("PASS ownership, stale revisions, clear, hidden items, moved row and select-all exception", flush=True)
        if not args.api_only:
            with browser_session(guest.base, root, login["password"]) as run:
                output = run(Path(__file__).with_suffix(".cjs"))
                assert "listSaved" in output.split("### Ran Playwright code")[0]
        else:
            client.call(endpoint, "POST", dict(payload, revision=client.call(page)["readingRun"]["revision"]))
        prior = client.call(page)["readingRun"]
        assert prior["saved"]
        load["revision"] = prior["revision"]
        saved = device.call(endpoint, "POST", load)
        assert saved["title"] == "小记47" and saved["total"] == 3
        assert not peer.call(route())["readingRun"]["saved"]
    if args.old_host:
        assert schema(root) == 72
        restored = root / "prior"
        rollback(root / "data/reader.sqlite3", restored / "data")
        with windows_host(restored, args.old_host) as (guest, _):
            client.base = guest.base
            assert schema(restored) == 70
            assert client.call("/books/"+ids["小记47"])["offset"] == 100
            assert "readingRun" not in client.call(page)
        with windows_host(restored, target) as (guest, _):
            client.base = guest.base
            assert schema(restored) == 72
            assert client.call(endpoint, "POST", load) == saved
        print("PASS 70 to 72, rollback copy on old server, upgrade preserving list and position", flush=True)
    with serve(root, target) as (guest, _):
        client.base = device.base = guest.base
        assert device.call(endpoint, "POST", load) == saved
        if not args.api_only:
            with tempfile.TemporaryDirectory(dir=root) as profile:
                with browser_session(guest.base, Path(profile), login["password"]) as run:
                    output = run(Path(__file__).with_suffix(".cjs"))
                    assert "listResumed" in output.split("### Ran Playwright code")[0]
            assert not client.call(page)["readingRun"]["saved"]
            assert client.call("/books/"+ids["小记2"])["revision"] == 0
            print("PASS second browser after restart, list, chapter offset, next book, return and explicit clear")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    parser.add_argument("--old-host", type=Path)
    parser.add_argument("--api-only", action="store_true")
    args = parser.parse_args()
    if args.old_host and not args.host:
        parser.error("--old-host requires --host")
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), args)
