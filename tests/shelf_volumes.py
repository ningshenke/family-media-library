"""Compare personal work pages with a complete synthetic shelf on two accounts."""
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
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home_books import HOME, add_comics
from windows_organizer_all import ROUTE, change
from windows_organizer_pages import fixture, request

PAGE = HOME + "&volume="
LABELS = HOME + "&facets=1"


def prepare(root):
    books = fixture(root, 10000)
    add_comics(root)
    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.executemany("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,1000)",
                       ((uid, key) for key, _ in books[:-1]))
        db.executemany("INSERT INTO pages(book,number,heading,body) VALUES(?,?,NULL,?)",
                       ((books[5][0], page, "沿河散步。" * 40) for page in range(10)))
        # Entries predating the shelf timestamp migration have no known join time.
        db.execute("UPDATE shelf SET added_at=NULL WHERE book=?", (books[1][0],))
        for n in [1, 9, 18]:
            db.execute("INSERT INTO shelf VALUES(?,?,?)", (uid, "issue"+str(n), 1100 if n == 9 else 900))
        db.execute("INSERT INTO shelf SELECT id,?,1000 FROM users WHERE name='other'", (books[6][0],))
        for i, tag in [(6, "藏起"), (61, "云"), (90, "云"), (-1, "架外")]:
            fields = dict(author="作者"+str(i), tags=[tag], series="合辑"+tag)
            db.execute("UPDATE book_embedded SET fields=? WHERE book=?", (json.dumps(fields), books[i][0]))
        for n in (9, 12, 18):
            db.execute("INSERT INTO book_embedded VALUES(?,?)",
                       ("issue"+str(n), json.dumps(dict(tags=["云"], author="画家"))))
    return books


def verify(admin, other, books):
    def page(index=0, **opts):
        return admin.call(PAGE + str(index) + "&" + urlencode(opts))["volume"]

    def key(i):
        return "book/"+books[i][0]

    def keys(data):
        return [row["key"] for row in data["rows"]]

    for bad in ["direction=sideways", "member=off", "status=new", "group=tag:", "group=folder"]:
        admin.call(PAGE+"0&"+bad, status=400)
    for i, mark in [(5, "want"), (61, "finished"), (90, "reading")]:
        admin.call("/books/"+books[i][0]+"/reading-status", "PUT", dict(mark=mark, revision=0))
    admin.call("/books/"+books[5][0]+"/progress", "PUT", dict(page=0, offset=0, revision=0))
    state = change(admin, ROUTE, admin.call(ROUTE), op="create", category="tag", name="仅自己隐藏",
                   files=[dict(kind="books", id=books[6][0])])
    tag = next(g["id"] for g in state["groups"] if g["name"] == "仅自己隐藏")
    change(admin, ROUTE, state, op="hideTag", group=tag, hidden=True)
    labels, size, _ = request(admin, LABELS)
    assert set(labels["authors"]) == {"合成作者", "作者61", "作者90", "画家"}
    assert labels["tags"] == ["云"] and labels["series"] == ["合辑云"]
    assert other.call(LABELS) == dict(authors=["作者6"], tags=["藏起"], series=["合辑藏起"])
    assert "volume" not in other.call(PAGE+"0")
    print("Visible labels", size, "bytes")
    full, all_bytes, _ = request(admin, HOME)
    data, size, _ = request(admin, PAGE+"0")
    vol = data["volume"]
    series = vol["rows"][0]["key"]
    assert series.startswith("series/") and vol["rows"][0]["subset"] == [0, 8, 17]
    assert len(data["series"][0]["chapters"]) == 18 and len(data["books"]) == 89
    assert vol["personal"] and vol["total"] == 9999 and len(vol["rows"]) == 72
    assert size < all_bytes//30 and len(full["books"]) >= 10000
    print("Shelf", all_bytes, "bytes, first page", size, "bytes")
    assert keys(vol)[1:] == [key(i) for i in range(9998, 9927, -1)]
    assert keys(page(1))[0] == key(9927)
    assert page(anchor=key(61))["page"] == (9999-61)//72
    assert keys(page(order="added", direction="asc"))[:2] == [series, key(0)]
    for direction in ("asc", "desc"):
        assert keys(page(999, order="added", direction=direction))[-1] == key(1)
    assert keys(page(order="title", direction="desc"))[:2] == [key(9998), key(9997)]
    assert keys(page(order="title", kind="text"))[:7] == [key(i) for i in [0, 1, 2, 3, 4, 5, 7]]
    assert keys(page(order="read", direction="asc"))[0] == key(5)
    assert keys(page(order="read"))[0] == key(5)
    assert keys(page(status="want")) == [key(5)]
    assert keys(page(group="series:合辑云", order="author")) == [key(61), key(90)]
    assert keys(page(group="tag:云", order="author", kind="text", direction="desc")) == [key(90), key(61)]
    assert keys(page(group="tag:云", author="作者61", status="finished", query="000061")) == [key(61)]
    assert page(group="tag:云", kind="comic")["rows"] == [dict(key=series, subset=[8, 17])]
    assert page(query="第12话", kind="comic")["available"] == 0
    assert not page(query="架外", group="tag:云")["available"]
    assert page(query="000090", status="finished")["available"] == 1
    assert page(query="000006", status="finished")["kept"] == 1
    assert not page(query="000006")["total"]
    print("PASS personal sort, directions, hidden tag, labels, account scope, comic subsets and counts")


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
        guest.call(LABELS, status=401)
        guest.call(PAGE+"0", status=401)
        verify(admin, other, books)
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_name("shelf_volumes_browser.cjs")).split("### Ran Playwright code")[0]
            assert "shelfPagesOK" in output, output[:300]
            print(output[:300])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--host", type=Path)
    group.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), windows_host if args.host else docker_host, args.host or args.image)
