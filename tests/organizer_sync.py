"""Exercise cross-device position checks and safe refresh in My Files on both hosts."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import tempfile

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_organizer_all import add_media, change, route
from windows_organizer_pages import ROUTE, fixture


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    with serve(root, target, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    books = fixture(root, 130)
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        add_media(db)
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.execute("INSERT INTO video_progress VALUES(?,'v1-2',42000,90000,1,100)", (uid,))
        db.execute("INSERT INTO audio_progress VALUES(?,'小径','a0-1',1200,12000,1,100)", (uid,))
    path = ROUTE + "/positions"
    with serve(root, target) as (guest, _):
        client.base = peer.base = guest.base
        before = client.call(route())
        book = dict(kind="books", id=books[61][0])
        others = [dict(kind="videos", id="v1-2"), dict(kind="audiobooks", id="a0-1"),
                  dict(kind="audiobooks", id="a0-0")]
        body = dict(owner=before["owner"], revision=before["revision"], hidden=False, items=[book, *others])
        guest.call(path, "POST", body, 401)
        peer.call(path, "POST", body, 409)
        assert peer.call(path, "POST", dict(body, owner=peer.call(route())["owner"])) == [None]*4
        assert client.call(path, "POST", body) == [
            None, dict(positionMs=42000, durationMs=90000), dict(positionMs=1200, durationMs=12000), None]
        full = [dict(kind="books", id=b[0]) for b in books[:49]]
        assert client.call(path, "POST", dict(body, items=full[:48])) == [None]*48
        for data in ([], full, [book, book], [dict(book, kind="other")]):
            client.call(path, "POST", dict(body, items=data), 400)
        for item in (dict(book, id="private-only"), dict(book, id="gone"), dict(others[1], kind="music")):
            client.call(path, "POST", dict(body, items=[book, item]), 409)
        after = change(client, route(), before, op="hide", files=[book], hidden=True)
        client.call(path, "POST", body, 409)
        current = dict(body, revision=after["revision"], items=[book])
        client.call(path, "POST", current, 409)
        assert client.call(path, "POST", dict(current, hidden=True)) == [None]
        change(client, route(), after, op="hide", files=[book], hidden=False)
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_suffix(".cjs"))
            assert "syncOK" in output.split("### Ran Playwright code")[0]
    with serve(root, target) as (guest, _):
        client.base = peer.base = guest.base
        point = route(q="000061", positions="true")
        assert client.call(point)["files"][0]["resume"]["displayPage"] == 8
        assert "resume" not in peer.call(point)["files"][0]
    print("PASS bounded position checks, hidden and private IDs, two sessions, offline retry, stale responses and restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
