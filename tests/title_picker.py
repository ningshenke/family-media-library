"""Measure title selection and read the last entry in a disposable 10,000-book catalog."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import secrets
import sqlite3
from statistics import median
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from comic_series import docker_host
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change
from windows_organizer_pages import fixture, request

NOTES = "/me/notebook/books?space="
DOWNLOAD = "/books?view=picker"


def seed(root, size=10000):
    books = fixture(root, size)
    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        db.executemany("INSERT INTO pages(book,number,heading,body) VALUES(?,?,NULL,?)",
                       ((books[i][0], page, "晚风吹过高山。🌙" * 30)
                        for i in [0, size-1] for page in range(10)))
        db.execute("UPDATE book_embedded SET fields=? WHERE book=?",
                   (json.dumps(dict(author="École", series="远方", tags=["晚风", "长篇"])), books[-1][0]))
    return books


def sample(client, path):
    runs = [request(client, path) for _ in range(3)]
    print(path, runs[0][1], "bytes, median", round(median(r[2] for r in runs), 1), "ms")
    return runs[0][:2]


def exercise(root, serve, host):
    login = dict(name="sample", password=secrets.token_hex(12))
    peer = dict(name="other", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", peer)
        other = Client(guest.base, guest.call("/auth/login", "POST", peer)["token"])
    books = seed(root)
    last = books[-1][0]
    with serve(root, host) as (guest, _):
        admin.base = other.base = guest.base
        admin.call("/books/"+last+"/review", "PUT", dict(body="最后一本的书评", revision=0))
        admin.call("/books/"+last+"/bookmarks", "POST", dict(page=0, offset=5))
        for path, full, key, term in [(NOTES, NOTES, "book", "q"), (DOWNLOAD, "/books", "selected", "query")]:
            first = path+"&pick=0"
            guest.call(first, status=401)
            old, old_bytes = sample(admin, full)
            data, size = sample(admin, first)
            assert data["total"] == 10000 and data["pageSize"] == len(data["books"]) == 40
            assert size < old_bytes / 50
            titles = old if isinstance(old, list) else old["books"]
            assert [b["id"] for b in titles] == [b[0] for b in books]
            assert [b["id"] for b in data["books"]] == [b[0] for b in books[:40]]
            assert [b["id"] for b in admin.call(path+"&pick=249")["books"]] == [b[0] for b in books[-40:]]
            args = lambda **params: first+"&"+urlencode(params)
            focused = admin.call(args(**{key: last}))["selected"]
            assert focused["hasReview"] and focused["id"] == last
            assert not admin.call(args(**{key: "private-only"}))["selected"]
            assert other.call(first)["total"] == 10001
            assert not other.call(args(**{key: last}))["selected"]["hasReview"]
            matches = admin.call(args(**{term: "ｅ́ＣＯＬＥ  远方 晚风 ＴＸＴ"}))
            assert matches["total"] == 1 and matches["books"][0]["id"] == last
            assert not admin.call(args(**{term: "私人副本"}))["total"]
            admin.call(args(**{term: "长"*129}), status=400)
        before = admin.call(ROUTE+"?page=0")
        def ref(n):
            return dict(kind="books", id=books[n][0])
        updated = change(admin, ROUTE, before, op="create", category="folder", name="随身",
                         files=[ref(i) for i in range(80)]+[ref(-1)])
        folder = str(next(g["id"] for g in updated["groups"] if g["name"] == "随身"))
        change(admin, ROUTE, updated, op="hide", files=[ref(72)], hidden=True)
        for path in [NOTES, DOWNLOAD]:
            admin.call(path+"&pick=0&revision="+before["revision"], status=409)
            page = admin.call(path+"&pick=0&book="+books[72][0]+"&selected="+books[72][0])
            assert page["total"] == 9999 and not page["selected"]
        assert admin.call(NOTES+"hidden&pick=0")["books"][0]["id"] == books[72][0]
        assert admin.call(NOTES+folder+"&pick=1")["books"][-1]["id"] == last
        assert not other.call(NOTES+folder+"&pick=0")["total"]
        print("PASS paged and legacy shapes, normalized search, private copy, scope and revision")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("title_picker_browser.cjs")).split("### Ran Playwright code")[0]
            assert "pickerOK" in result
            print(result[:250])
        assert admin.call("/books/"+last+"/review")["body"] == "最后一本的书评"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--host", type=Path)
    group.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), windows_host if args.host else docker_host, args.host or args.image)
