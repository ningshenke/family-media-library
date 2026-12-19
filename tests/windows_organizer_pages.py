"""Measure a disposable indexed catalog through the packaged Windows server."""
import argparse
from contextlib import closing
import hashlib
import json
from pathlib import Path
import secrets
import sqlite3
from statistics import median
import tempfile
import time
from urllib.parse import urlencode
from urllib.request import Request

from browser_session import browser_session
from notebook import Client, HTTP
from windows_comic_upgrade import windows_host

ROUTE = "/me/organizer"


def fixture(root, size):
    # Seed the index with shared files, one personal OPDS entry, and no real media.
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        data = [(hashlib.sha256(str(i).encode()).hexdigest(), f"合成藏书 {i:06d}") for i in range(size)]
        db.executemany("INSERT INTO books(id,title,format,pages) VALUES(?,?,'txt',10)", data)
        db.executemany("INSERT INTO locations(path,book) VALUES(?,?)",
                       ((name + ".txt", key) for key, name in data))
        db.executemany("INSERT INTO book_embedded(book,fields) VALUES(?,?)",
                       ((key, json.dumps({"author": "École" if i == 90 else "合成作者"}))
                        for i, (key, _) in enumerate(data)))
        db.executemany("INSERT INTO pages(book,number,heading,body) VALUES(?,?,NULL,?)",
                       ((data[61][0], page, "林间来信。" * 50) for page in range(10)))
        db.execute("INSERT INTO opds_owners(book,user_id) SELECT 'private-only',id FROM users WHERE name='other'")
        db.execute("INSERT INTO books VALUES('private-only','私人副本','txt',1)")
        db.execute("INSERT INTO locations VALUES('.reader-acquired/other/book.txt','private-only')")
        return data


def request(client, path, body=None):
    url = client.base + "/api/v1" + path
    headers = {"Authorization": "Bearer " + client.token, "Content-Type": "application/json"}
    start = time.perf_counter()
    with HTTP.open(Request(url, method="PUT" if body else "GET", headers=headers,
                           data=json.dumps(body).encode() if body else None), timeout=40) as response:
        raw = response.read()
    took = (time.perf_counter()-start)*1000
    return json.loads(raw), len(raw), took


def measure(client, path, label, count=5):
    for edit in (False, True):
        times = []
        state, _, _ = request(client, path)
        for i in range(count):
            body = None
            if edit:
                layout = "list" if state["layout"] == "grid" else "grid"
                body = dict(owner=state["owner"], revision=state["revision"],
                            change=dict(op="layout", layout=layout))
            state, size, took = request(client, path, body)
            times.append(took)
        print(label, "PUT" if edit else "GET", len(state["files"]), "files,", size,
              "bytes, median", round(median(times), 1), "ms", flush=True)
    return state


def exercise(root, args):
    with windows_host(root, args.old_host, setup=True) as (guest, code):
        login = dict(name="sample", password=secrets.token_hex(12))
        token = guest.call("/auth/setup", "POST", dict(login, code=code))["token"]
        Client(guest.base, token).call("/users", "POST", dict(name="other", password=secrets.token_hex(12)))
    assert args.size >= 97
    books = fixture(root, args.size)
    with windows_host(root, args.old_host) as (guest, _):
        client = Client(guest.base, token)
        old = measure(client, ROUTE, "full")
        assert len(old["files"]) == len(books)
    if not args.host:
        return

    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base
        new = measure(client, ROUTE + "?page=0", "page")
        legacy = client.call(ROUTE)
        assert new["files"] == old["files"][:48] == legacy["files"][:48]
        assert new["total"] == len(books) and len(legacy["files"]) == len(books)
        assert new["pageSize"] == 48 and "page" not in legacy
        assert not any(f["title"] == "私人副本" for f in old["files"])
        assert len(json.dumps(new, ensure_ascii=False).encode()) < 20000

        def view(page=0, **options):
            return client.call(ROUTE + "?" + urlencode(dict(page=page, **options)))

        def change(state, op, status=200, page=0, **options):
            return client.call(ROUTE + "?page=" + str(page), "PUT", dict(
                owner=state["owner"], revision=state["revision"], change=dict(op=op, **options)), status)

        last = (len(books)-1) // 48
        assert view(1)["files"] == old["files"][48:96]
        assert view(last+500)["files"] == old["files"][last*48:]
        assert view(q="éCOLE")["files"] == old["files"][90:91]
        assert view(q=books[-1][1])["files"] == old["files"][-1:]
        assert view(kind="comics")["total"] == 0
        client.call(ROUTE + "?page=0&kind=invalid", status=400)
        client.call(ROUTE + "?page=0&group=1", status=400)
        client.call(ROUTE + "?page=-1", status=400)
        refs = [dict(kind="books", id=f["id"]) for f in old["files"][last*48:]]
        change(new, "create", 400, category="tag", name="拒绝越权",
               files=refs+[dict(kind="books", id="private-only")])
        current = change(new, "create", category="tag", name="远行", files=refs)
        gid, = [g["id"] for g in current["groups"]]
        assert len(view(q="远行")["files"]) == len(refs)
        assert view(space="tag")["groups"][0]["count"] == len(refs)
        assert view(space="tag", group=gid)["total"] == len(refs)
        change(new, "hide", 409, hidden=True, files=refs)
        current = change(current, "hideTag", group=gid, hidden=True, page=last)
        assert current["total"] == last*48 and current["page"] == last-1
        assert current["files"] == old["files"][(last-1)*48:last*48]
        assert view(space="tag")["groups"][0]["count"] == 0
        assert not view(q="远行")["files"] and view(space="hidden", q="远行")["total"] == len(refs)
        assert not view(space="tag", group=gid)["files"]
        current = change(current, "remove", group=gid)
        assert current["total"] == len(books)
        assert view(space="hidden")["total"] == 0
        print("PASS last page clamped after hide, Unicode, tag counts, legacy, stale edit, private book", flush=True)
        if args.browser:
            with browser_session(guest.base, root, login["password"]) as run:
                result = run(Path(__file__).with_name("organizer_pages_browser.cjs"))
                assert "crossPageOK" in result.split("### Ran Playwright code")[0], result[:400]
            print("PASS select across pages, jump, out-of-order search, concurrent edit", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--old-host", type=Path, required=True)
    parser.add_argument("--host", type=Path)
    parser.add_argument("--browser", action="store_true")
    parser.add_argument("--size", type=int, default=10000)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
