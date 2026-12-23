"""Measure complete folder previews and verify positions on paginated copies."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import tempfile
from statistics import median
from time import perf_counter

from notebook import Client
from offline_groups import docker_host
from offline_issue_moves import PATH
from windows_comic_upgrade import windows_host
from windows_organizer_all import route

SIZE = 1024
FIRST = "&directory=1&manage=1"
QUERY = PATH+"?visibility=1&sequence=1&rosters=1&transfers=1&covers=1&coverEdits=1"


def book(n):
    return f"volume-{n:04d}"


def catalog(root):
    # Only index shape and pagination are under test here. Decoding images and
    # scanning real archives are covered in offline_comic_conversion.py.
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.executemany("INSERT INTO books(id,title,format,pages) VALUES(?,?,?,3)",
                       ((book(n), f"山海第{n}话", "cbz" if n <= SIZE else "txt")
                        for n in range(1, 8193)))
        db.executemany("INSERT INTO locations(path,book) VALUES(?,?)",
                       ((f"散卷{n}/山海第{n}话.cbz", book(n)) for n in range(1, SIZE+1)))
        db.executemany("INSERT INTO organizer_groups(id,owner,name,category) VALUES(?,?,?,'folder')",
                       ((i, uid, "全卷" if i == 1 else f"选卷{i-1}") for i in range(1, 66)))
        db.executemany("INSERT INTO organizer_members(owner,kind,item,group_id) VALUES(?,'books',?,?)",
                       ((uid, book(n), group) for n in range(1, SIZE+1)
                        for group in (1, 2+(n-1)//16)))
        db.execute("INSERT INTO organizer_hidden VALUES(?,'books',?)", (uid, book(257)))


def measure(client, owner, include_comics=False):
    previous = None
    for mode in ("plain", "conversion"):
        elapsed = []
        for start in range(1, SIZE, 256):
            ids = [dict(kind="books", id=book(n)) for n in range(start, start+256)]
            data = dict(owner=owner, items=ids)
            url = QUERY + (FIRST if start == 1 else "")
            if mode == "conversion":
                url += "&conversion=1"
            if include_comics:
                url += "&comics=1&issueGuides=1&issueKeys=1"
            a = perf_counter()
            result = client.call(url, "POST", data, timeout=60)
            elapsed.append(round((perf_counter()-a)*1000))
            if mode == "plain":
                assert "issueConversion" not in result
                continue
            assert result["issueConversion"]
            folders = result["directory"] if start == 1 else result["groups"]
            whole = next(g["conversion"] for g in folders if g["id"] == 1)
            assert previous is None or previous == whole
            assert whole["total"] == SIZE and not whole["blocked"]
            previous = whole
            assert len(result["items"]) == 256
            for n, row in enumerate(result["items"], start):
                assert row["id"] == book(n) and row["hidden"] == (n == 257)
                slots = dict(row["convertSlots"])
                assert slots == {1: n, 2+(n-1)//16: (n-1)%16+1}, (n, slots)
        print("PASS", mode, "with comic descriptors" if include_comics else "membership only",
              "page ms", elapsed, "total", sum(elapsed), flush=True)
    return sum(elapsed)


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    with serve(root, args.compare_host or target, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        owner = client.call(route())["owner"]
    catalog(root)
    if args.compare_host:
        # Compare compatible installers on one disposable catalog, after
        # setup and startup. Time only the four HTTP requests per mode.
        hosts = [args.compare_host, args.host]
        totals = [[], []]
        for index in (0, 1, 1, 0, 0, 1):
            with serve(root, hosts[index]) as (guest, _):
                client.base = guest.base
                totals[index].append(measure(client, owner, True))
        print("Folder preview ms, previous/current", totals, "medians", *map(median, totals))
        return
    with serve(root, target) as (guest, _):
        client.base = guest.base
        measure(client, owner)
        measure(client, owner, True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    target = p.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    p.add_argument("--compare-host", type=Path, help="previous Windows Host with the same database schema")
    args = p.parse_args()
    if args.compare_host and not args.host:
        p.error("--compare-host requires --host")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), args)
