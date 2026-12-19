"""Check the household library and the smaller home snapshot on isolated hosts."""
import argparse
import gzip
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
from statistics import median
import tempfile
from urllib.request import Request

from browser_session import browser_session
from notebook import Client, HTTP
from windows_comic_upgrade import windows_host
from windows_organizer_pages import fixture, request

HOME = "/books?view=home"


def measure(client, path, label):
    results = [request(client, path) for _ in range(5)]
    print(label, results[0][1], "bytes, median", round(median(r[2] for r in results), 1), "ms")
    return results[0][0]


def wire(client, path, label):
    # Ask for the same authenticated representation with and without gzip.
    def fetch(accept):
        headers = {"Authorization": "Bearer " + client.token, "Accept-Encoding": accept}
        with HTTP.open(Request(client.base + "/api/v1" + path, headers=headers), timeout=40) as response:
            assert "no-store" in response.headers["Cache-Control"].lower()
            assert "accept-encoding" in response.headers["Vary"].lower()
            return response.headers.get("Content-Encoding"), response.read()

    coding, original = fetch("gzip;q=0, identity")
    assert not coding
    coding, packed = fetch("gzip")
    assert coding == "gzip" and gzip.decompress(packed) == original and len(packed) < len(original)
    print(label, len(original), "raw bytes,", len(packed), "gzip bytes, identical after decode")


def add_comics(root):
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        # An old isolated album with no server progress must be recoverable.
        items = [("album", "旧画集", "旧画集.cbz")] + [
            (f"issue{i}", f"第{i}话", f"故事/合成藏书 000003/第{i}话.cbz") for i in range(1, 19)]
        for key, name, path in items:
            db.execute("INSERT INTO books VALUES(?,?,'cbz',1)", (key, name))
            db.execute("INSERT INTO locations VALUES(?,?)", (path, key))
        # Place the album outside both the arrival window and the series.
        for i in range(12):
            db.execute("INSERT INTO books VALUES(?,?,'txt',1)", (f"new{i}", f"故事{i}"))
            db.execute("INSERT INTO locations VALUES(?,?)", (f"故事{i}.txt", f"new{i}"))


def exercise(root, args):
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    with windows_host(root, args.old_host, setup=True) as (guest, code):
        reader = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        reader.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    assert args.size >= 105
    titles = fixture(root, args.size)
    with windows_host(root, args.old_host) as (guest, _):
        reader.base = guest.base
        old = measure(reader, "/books", "legacy")
        assert len(old) == args.size and reader.call(HOME, timeout=40) == old
    with windows_host(root, args.host) as (guest, _):
        member.base = reader.base = guest.base
        guest.call(HOME, status=401)
        guest.call("/books?only=private-only", status=401)
        home = measure(reader, HOME, "home")
        wire(reader, HOME, "home")
        wire(reader, "/books", "full library")
        assert not home["series"] and len(home["books"]) == 12
        assert [b["id"] for b in home["books"]] == [key for key, _ in titles[-12:]]
        assert reader.call("/books", timeout=40) == old
        assert not reader.call("/books?only=private-only")
        assert member.call("/books?only=private-only")[0]["id"] == "private-only"
        assert reader.call("/books?only=" + titles[61][0])[0]["title"] == titles[61][1]
        if args.browser:
            with browser_session(guest.base, root, login["password"]) as run:
                result = run(Path(__file__).with_name("home_books_browser.cjs"))
                assert "homeBooksOK" in result.split("### Ran Playwright code")[0], result[:400]
            print("PASS open older non-shelf title, return, resume, full library")
        else:
            reader.call("/books/" + titles[61][0] + "/progress", "PUT", dict(page=0, offset=0, revision=0))
        reader.call("/books/" + titles[2][0] + "/shelf", "PUT", dict(on=True), 204)
        snapshot = measure(reader, HOME, "home after reading and adding a book")["books"]
        assert len(snapshot) == 14 and snapshot[0]["onShelf"] and snapshot[1]["page"] == 0
        assert len(member.call(HOME)["books"]) == 12
        route = "/me/organizer?page=0"
        state = reader.call(route)
        hidden = {titles[i][0] for i in (2, 61, -1)}
        change = dict(op="hide", hidden=True, files=[dict(kind="books", id=key) for key in hidden])
        state = reader.call(route, "PUT", dict(owner=state["owner"], revision=state["revision"], change=change))
        filtered = measure(reader, HOME, "home after hiding")["books"]
        assert [b["id"] for b in filtered] == [k for k, _ in titles[-13:-1]]
        for key in hidden:
            assert not reader.call("/books?only=" + key)
            assert member.call("/books?only=" + key)
        print("PASS shelf, progress, private OPDS, hide before limit and single-title access")
    add_comics(root)
    with windows_host(root, args.host) as (guest, _):
        reader.base = guest.base
        home = reader.call(HOME)
        assert home["series"] == reader.call("/comic-series?gallery=1")
        assert len(home["series"]) == 1 and len(home["series"][0]["chapters"]) == 18
        ids = {b["id"] for b in home["books"]}
        assert ids == {f"issue{i}" for i in range(1, 19)} | {f"new{i}" for i in range(12)} | {titles[3][0]}
        assert {b["id"] for b in reader.call(HOME + "&recovery=1")["books"]} == ids | {"album"}
        print("PASS entire series, same-name title, standalone strip recovery")

    # Exercise a real personal shelf and the all-shelved worst case on the
    # second account. Neither case may truncate personal data to the preview.
    for count in sorted({min(args.size, 250), args.size}):
        with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
            uid, = db.execute("SELECT id FROM users WHERE name='other'").fetchone()
            db.executemany("INSERT OR IGNORE INTO shelf(user_id,book) VALUES(?,?)",
                           ((uid, key) for key, _ in titles[:count]))
        with windows_host(root, args.host) as (guest, _):
            member.base = guest.base
            current = measure(member, HOME, f"home with {count} shelved")["books"]
            assert {b["id"] for b in current if b["onShelf"]} == {key for key, _ in titles[:count]}
            assert all(b["shelf"]["onShelf"] == b["onShelf"] for b in current)
            wire(member, HOME, f"{count} shelved")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--old-host", required=True, type=Path)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--size", type=int, default=10000)
    parser.add_argument("--browser", action="store_true")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
