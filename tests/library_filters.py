"""Exercise gallery filter counts, exact author matching and account boundaries."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import secrets
import sqlite3
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from comic_series import docker_host
from library_volumes import PAGE, page
from notebook import Client
from title_picker import seed
from windows_comic_upgrade import windows_host
from windows_home_books import add_comics
from windows_organizer_all import ROUTE, change
from windows_organizer_pages import request

AUTHORS = "/books?view=library&authors="


def prepare(root):
    books = seed(root)
    add_comics(root)
    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.execute("PRAGMA foreign_keys=ON")

        def author(index):
            if index < 160:
                return "河岸"
            if index in (160, 161):
                return "隐身作者"
            return "作者 " + str(index)

        db.executemany("UPDATE book_embedded SET fields=? WHERE book=?",
                       ((json.dumps(dict(author=author(i))), key) for i, (key, _) in enumerate(books)))
        db.executemany("INSERT INTO book_embedded(book,fields) VALUES(?,?)",
                       [(f"issue{i}", json.dumps(dict(author="画师甲" if i <= 9 else "画师乙")))
                        for i in range(1, 19)] + [("private-only", json.dumps(dict(author="私人作者")))])
        db.execute("INSERT OR REPLACE INTO reading_spans VALUES(?,9,10,990,1000)", (books[0][0],))
        db.execute("DELETE FROM shelf WHERE user_id=?", (uid,))
        db.executemany("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,1000)",
                       [(uid, books[i][0]) for i in range(100) if i != 61] +
                       [(uid, "issue"+str(i)) for i in [1, 2, 18]])
    return books


def setup(client, books):
    for i, mark in [(1, "want"), (2, "finished"), (3, "reading")]:
        client.call("/books/"+books[i][0]+"/reading-status", "PUT", dict(mark=mark, revision=0))
    for i, pos in [(0, 9), (61, 0)]:
        client.call("/books/"+books[i][0]+"/progress", "PUT", dict(page=pos, offset=0, revision=0))
    data = change(client, ROUTE, client.call(ROUTE), op="create", category="tag", name="待整理",
                  files=[dict(kind="books", id=books[i][0]) for i in (160, 161)])
    tag = next(g["id"] for g in data["groups"] if g["name"] == "待整理")
    change(client, ROUTE, data, op="hideTag", group=tag, hidden=True)


def verify(admin, other, books):
    for bad in ["status=pending", "status=want&reading=1", "member=all", "inspect=3", "author="+"x"*501]:
        admin.call(PAGE+"0&"+bad, status=400)
    admin.call(AUTHORS+"-1", status=400)
    data, size, _ = request(admin, AUTHORS+"0")
    assert len(data["authors"]) == data["pageSize"] == 40 and data["total"] == 9841
    print("Author names", size, "bytes for", len(data["authors"]), "of", data["total"])
    assert len(admin.call(AUTHORS+"999")["authors"]) == 1
    for term in ["私人作者", "隐身作者"]:
        addr = AUTHORS+"0&"+urlencode(dict(query=term))
        assert not admin.call(addr)["authors"] and other.call(addr)["authors"] == [term]
        assert page(admin, inspect=1, author=term)["total"] == 0
    names = admin.call(AUTHORS+"0&"+urlencode(dict(query="作者 １９")))["authors"]
    assert names[:2] == ["作者 190", "作者 191"]
    actual, size, _ = request(admin, PAGE+"0&inspect=1&"+urlencode(dict(author="河岸", member="on")))
    assert actual == {"total": 99, "available": 0} and size < 50
    print("Count", size, "bytes", actual)
    legacy = [b for b in admin.call("/books") if b["metadata"].get("author") == "河岸"]
    assert len(legacy) == 160

    def match(b, status):
        shelf = b["shelf"]
        if status == "want":
            return shelf["effective"] == "want"
        if shelf["mark"] == "finished" or shelf["effective"] == "finished":
            return status == "finished"
        return status == ("reading" if b["page"] is not None or shelf["mark"] == "reading" else "new")

    for status in ["reading", "finished", "new", "want"]:
        filtered = [b["id"] for b in legacy if match(b, status)]
        assert page(admin, inspect=1, author="河岸", status=status)["total"] == len(filtered)
        actual = []
        for index in range((len(filtered)+71)//72):
            data = page(admin, index, author="河岸", status=status)["volume"]
            actual.extend(row["key"][5:] for row in data["rows"])
        assert actual == filtered, status
    assert page(admin, author="河岸", status="finished", inspect=1)["total"] == 2
    assert page(admin, author="河岸", member="off", status="reading")["books"][0]["id"] == books[61][0]
    assert page(admin, reading=1, member="on")["volume"]["total"] == 1
    # The numeric suffix also matches issue 1 in 合成藏书 000003.
    matches = page(admin, query="合成藏书 000001")["volume"]["rows"]
    assert {w["key"] for w in matches} == {"book/"+books[1][0], "series/故事/合成藏书 000003"}, matches
    hint = page(admin, status="want", member="off", inspect=1, query="合成藏书 000001")
    assert hint == dict(total=0, available=len(matches)), hint
    for who, member, subset in [("画师甲", "on", [0, 1]), ("画师乙", "off", list(range(9, 17)))]:
        scope = dict(kind="comic", author=who, member=member, status="new")
        assert page(admin, inspect=1, **scope)["total"] == 1
        work = page(admin, **scope)
        assert len(work["series"][0]["chapters"]) == 18
        assert work["volume"]["rows"][0]["subset"] == subset
    print("PASS shelf and status parity, hidden tags, private authors and grouped issues")


def exercise(root, serve, host):
    login = dict(name="sample", password=secrets.token_hex(12))
    peer = dict(name="other", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", peer)
        other = Client(guest.base, guest.call("/auth/login", "POST", peer)["token"])
    books = prepare(root)
    with serve(root, host) as (guest, _):
        admin.base = other.base = guest.base
        guest.call(AUTHORS+"0", status=401)
        guest.call(PAGE+"0&inspect=1", status=401)
        setup(admin, books)
        verify(admin, other, books)
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_name("library_filters_browser.cjs")).split("### Ran Playwright code")[0]
            assert "filtersOK" in output, output[:300]
            print(output[:300])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--host", type=Path)
    group.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), windows_host if args.host else docker_host, args.host or args.image)
