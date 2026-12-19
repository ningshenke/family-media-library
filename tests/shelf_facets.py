"""Check account-specific, searchable shelf menus with a large generated catalog."""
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
from windows_home_books import HOME
from windows_organizer_all import ROUTE, change
from windows_organizer_pages import fixture, request

LABELS = HOME + "&facets=1"


def prepare(root):
    books = fixture(root, 10000)

    def fields(i):
        # The last author and series point to a readable book outside the
        # preview. A different book is tagged with the same name.
        n = {61: 9999, 9999: 61}.get(i, i)
        return json.dumps(dict(author=f"作者 {n}", series=f"主题 {n}", tags=[f"主题 {i}"]), ensure_ascii=False)

    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        peer, = db.execute("SELECT id FROM users WHERE name='other'").fetchone()
        db.executemany("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,1000)",
                       ((uid, key) for key, _ in books[1:]))
        db.executemany("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,1000)",
                       ((peer, key) for key, _ in books[:20]))
        db.executemany("UPDATE book_embedded SET fields=? WHERE book=?",
                       ((fields(i), key) for i, (key, _) in enumerate(books)))
    return books


def setup(admin, books):
    change(admin, ROUTE, admin.call(ROUTE), op="hide", hidden=True,
           files=[dict(kind="books", id=books[6][0])])


def verify(admin, other, books):
    setup(admin, books)
    for arg in ["facet=no", "facet=group&facetPage=-1", "facet=author&query="+"a"*513]:
        admin.call(LABELS+"&"+arg, status=400)
    legacy, full, _ = request(admin, LABELS)
    assert set(legacy) == {"authors", "series", "tags"} and all(len(v) == 9998 for v in legacy.values())
    menu, size, _ = request(admin, LABELS+"&facet=menu")
    assert menu == dict(authors=[], series=[], tags=[], longAuthors=True, longGroups=True)
    short = other.call(LABELS+"&facet=menu")
    assert not short["longAuthors"] and not short["longGroups"]
    for key, prefix in [("authors", "作者 "), ("tags", "主题 "), ("series", "主题 ")]:
        assert len(short[key]) == 20
        for n in [0, 6]:
            assert prefix+str(n) in short[key] and prefix+str(n) not in legacy[key]

    def names(kind, page=0, query=""):
        return request(admin, LABELS+"&"+urlencode(dict(facet=kind, facetPage=page, query=query)))

    first, first_size, _ = names("author")
    assert first["pageSize"] == len(first["items"]) == 40 and first["total"] == 9998
    assert [i["name"] for i in first["items"]] == [f"作者 {n}" for n in range(1, 42) if n != 6]
    assert names("author", 1)[0]["items"][0]["name"] == "作者 42"
    last = names("author", 9999)[0]
    assert last["page"] == 249 and last["items"][-1]["name"] == "作者 9999"
    groups, group_size, _ = names("group")
    assert groups["total"] == 19996 and len(groups["items"]) == 40
    assert not names("tag", 9, "不存在")[0]["items"]
    for kind in ("series", "tag", "group"):
        result = names(kind, query=" 主 题９９９９ ")[0]
        assert result["items"] == [dict(kind=k, name="主题 9999")
                                   for k in (["series", "tag"] if kind == "group" else [kind])]
    assert size < 200 and max(first_size, group_size) < 3000 < full
    print("Label response bytes: legacy", full, "menu", size, "authors", first_size, "groups", group_size)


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
        guest.call(LABELS+"&facet=group", status=401)
        verify(admin, other, books)
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_name("shelf_facets_browser.cjs")).split("### Ran Playwright code")[0]
            assert "facetsOK" in output, output[:300]
            print(output[:300])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--host", type=Path)
    group.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), windows_host if args.host else docker_host, args.host or args.image)
