"""Exercise resume, home layout and long series with an isolated library."""
import argparse
from contextlib import closing
import hashlib
from pathlib import Path
import secrets
import sqlite3
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home_books import HOME, measure, wire
from windows_organizer_pages import fixture

PREVIEW = HOME + "&preview=0"


def seed(root, size, issues):
    books = fixture(root, size)
    comics = [(hashlib.sha256(f"issue{i}".encode()).hexdigest(), f"第{i}话") for i in range(1, issues+1)]
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.executemany("INSERT INTO progress(user_id,book,page,offset,revision,updated_at) VALUES(?,?,1,0,1,?)",
                       ((uid, key, 100000+i) for i, (key, _) in enumerate(books)))
        db.executemany("INSERT INTO books(id,title,format,pages) VALUES(?,?,'cbz',12)", comics)
        db.executemany("INSERT INTO locations(path,book) VALUES(?,?)",
                       ((f"连载/山间游记/{name}.cbz", key) for key, name in comics))
        db.executemany("INSERT INTO progress(user_id,book,page,offset,revision,updated_at) VALUES(?,?,3,0,1,?)",
                       ((uid, key, 200000+i) for i, (key, _) in enumerate(comics[:-1])))
        db.executemany("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,?)",
                       ((uid, key, 300000+i) for i, (key, _) in enumerate(comics)))
    return books, comics


COMPACT = PREVIEW + "&compact=1"


def expand(data):
    fields = data.pop("columns")

    def unpack(key, row):
        return dict(zip(fields[key], row, strict=True)) if isinstance(row, list) else row

    books = data["books"] = [unpack("book", row) for row in data["books"]]
    for book in books:
        for name in ("shelf", "cover"):
            book[name] = unpack(name, book[name])
    for group in data["series"]:
        for ch in group["chapters"]:
            assert type(ch["book"]) is int
            ch["book"] = books[ch["book"]]["id"]
    return data


def check(client, legacy, compact):
    full = {b["id"]: b for b in legacy["books"]}
    assert compact["series"] == legacy["series"]
    ids = set()
    for row in compact["books"]:
        key = row["id"]
        ids.add(key)
        assert {**row, "libraryOrder": full[key]["libraryOrder"]} == full[key]
    for table in (legacy, compact):
        rows = sorted(table["books"], key=lambda b: b["libraryOrder"])
        if table is legacy:
            expected = [b["id"] for b in rows if b["id"] in ids]
        else:
            assert expected == [b["id"] for b in rows]
    assert client.call("/me/home-layout")["revision"] == compact["layoutRevision"]
    return ids


def exercise(root, host, size, issues, browser):
    login = dict(name="sample", password=secrets.token_hex(14))
    other = dict(name="other", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    books, comics = seed(root, size, issues)
    with windows_host(root, host) as (guest, _):
        client.base = member.base = guest.base

        guest.call(COMPACT, status=401)
        legacy = measure(client, PREVIEW, "legacy")
        wire(client, PREVIEW, "legacy")
        assert len(legacy["books"]) == size + issues and "columns" not in legacy
        compact = expand(measure(client, COMPACT, "compact"))
        wire(client, COMPACT, "compact")
        ids = check(client, legacy, compact)
        assert compact["historyPartial"] and len(ids) == issues + 36
        assert set(k for k, _ in comics) <= ids and books[61][0] not in ids
        member_home = expand(member.call(COMPACT))
        check(member, member.call(PREVIEW), member_home)
        assert not member_home["historyPartial"]
        assert all(not b["onShelf"] and b["page"] is None for b in member_home["books"])
        wire(member, COMPACT, "empty history")
        print("PASS matching rows, ordered chapters, separate accounts and old clients")
        if browser:
            with browser_session(guest.base, root, login["password"]) as run:
                output = run(Path(__file__).with_name("home_history_browser.cjs"))
                assert "historyOK" in output.split("### Ran Playwright code")[0], output[:350]
            print("PASS compact resume, last issue, find and pin an old book, read, return and reopen")

        layout = client.call("/me/home-layout")
        layout["layout"]["pinned"] = ["books/" + books[12][0]]
        layout["layout"]["hidden"] = ["books/" + key for key, _ in books[-60:]]
        client.call("/me/home-layout", "PUT", layout)
        route = "/me/organizer?page=0"
        state = client.call(route)
        change = dict(op="hide", hidden=True, files=[dict(kind="books", id=key)
                      for key in (books[-1][0], comics[-2][0])])
        client.call(route, "PUT", dict(owner=state["owner"], revision=state["revision"], change=change))
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.executemany("INSERT INTO shelf_marks VALUES(?,?,'finished',1)",
                       ((uid, key) for key, _ in books[-95:-60]))
        db.execute("INSERT INTO book_last_opened VALUES(?,?,?)", (uid, books[3][0], 400000))
        db.execute("INSERT INTO book_last_opened VALUES(?,?,?)", (uid, books[-95][0], 5_000_000_000_000))
        db.execute("UPDATE progress SET updated_at=99999 WHERE user_id=? AND updated_at < 200000", (uid,))
    with windows_host(root, host) as (guest, _):
        client.base = member.base = guest.base
        compact = expand(client.call(COMPACT))
        ids = check(client, client.call(PREVIEW, timeout=40), compact)
        assert {books[i][0] for i in (3, 12, 22, -95, -60)} <= ids, [
            i for i in (3, 12, 22, -95, -60) if books[i][0] not in ids]
        assert not {books[-1][0], comics[-2][0], "private-only"} & ids
        assert comics[-2][0] in {b["id"] for b in expand(member.call(COMPACT))["books"]}
        print("PASS edited layout, finished marks, last open, ties, personal and private entries")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--size", type=int, default=10000)
    parser.add_argument("--issues", type=int, default=1800)
    parser.add_argument("--browser", action="store_true")
    args = parser.parse_args()
    assert 180 <= args.size <= 50000 and args.issues >= 100
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), args.host, args.size, args.issues, args.browser)
