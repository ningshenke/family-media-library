"""Home must keep exact issue positions and fetch only the chosen full directory."""
import argparse
import hashlib
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from comic_series import docker_host
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home_history import COMPACT, expand, seed
from windows_offline_series import prepare
from windows_organizer_all import ROUTE, change
from windows_organizer_pages import request

SHORT = COMPACT + "&summaries=1"


def directory(series):
    return "/books?" + urlencode(dict(view="directory", only=series["chapters"][0]["book"],
                                      revision=series["summary"]["revision"]))


def large(root, serve, host):
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    books, comics = seed(root, 10000, 1800)
    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.executemany("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,?)",
                       ((uid, k, 400000+i) for i, (k, _) in enumerate(books)))
    with serve(root, host) as (guest, _):
        admin.base = peer.base = guest.base
        for suffix in ("&shelfMode=list&order=added", "&shelfMode=covers&order=title", ""):
            legacy, size, _ = request(admin, COMPACT+suffix)
            data, small, _ = request(admin, SHORT+suffix)
            print(suffix or "default", len(legacy["books"]), size, "->", len(data["books"]), small)
            assert data["summarized"] and data["historyPartial"] and small < size//6
            if suffix:
                assert data["shelfWindow"] == legacy["shelfWindow"]
            series, = expand(data)["series"]
            summary = series["summary"]
            assert summary["count"] == summary["onShelf"] == 1800
            assert summary["history"] == 1799 and summary["pages"] == 21600
            assert summary["gaps"]["count"] == 0 and len(series["chapters"]) < 20
            assert 1799 in [c["number"] for c in series["chapters"]]
            full, = expand(legacy)["series"]
            for c in series["chapters"]:
                assert c["before"] == c["slot"]*12
                assert c["book"] == full["chapters"][c["slot"]]["book"]
        url = directory(series)
        guest.call(url, status=401)
        peer.call(url, status=409)
        assert expand(admin.call(url))["series"] == [full]
        assert len(expand(admin.call(SHORT+"&recovery=1"))["series"][0]["chapters"]) == 1800
        assert expand(peer.call(SHORT))["series"][0]["summary"]["history"] == 0
        with browser_session(guest.base, root, login["password"]) as run:
            assert "historyOK" in run(Path(__file__).with_name("home_history_browser.cjs")).split("### Ran Playwright code")[0]
        layout = admin.call("/me/home-layout")
        layout["layout"]["hidden"] = ["books/"+comics[299][0]]
        admin.call("/me/home-layout", "PUT", layout)
        with browser_session(guest.base, root, login["password"]) as run:
            out = run(Path(__file__).with_name("home_comic_layout_browser.cjs")).split("### Ran Playwright code")[0]
            assert "layoutOK" in out, out[:320]
        layout = admin.call("/me/home-layout")
        layout["layout"]["hidden"] = []
        layout["layout"]["pinned"] = ["books/"+comics[299][0]]
        admin.call("/me/home-layout", "PUT", layout)
        change(admin, ROUTE, admin.call(ROUTE), op="hide", hidden=True,
               files=[dict(kind="books", id=comics[-2][0])])
        admin.call(url, status=409)
        reduced, = expand(admin.call(SHORT))["series"]
        assert reduced["summary"]["count"] == 1799
        assert {300, 1798} <= {c["number"] for c in reduced["chapters"]}
        after = expand(admin.call(directory(reduced)))
        assert len(after["books"]) == 1799 and all(b["id"] != comics[-2][0] for b in after["books"])
        assert expand(peer.call(SHORT))["series"][0]["summary"]["count"] == 1800
        print("PASS long history, pins, visibility, stale directory, isolation, recovery and old protocol")


def variants(root, serve, host):
    # Real IDs, arbitrary labels and independent shelf state per issue.
    login = dict(name="sample", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        a = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()

        def issue(folder, number, suffix=""):
            title = f"第{number:03}话{suffix}"
            path = folder+"/"+title+".cbz"
            key = hashlib.sha256(path.encode()).hexdigest()
            db.execute("INSERT INTO books VALUES(?,?,'cbz',8)", (key, title))
            db.execute("INSERT INTO locations VALUES(?,?)", (path, key))
            return key

        for n in range(1, 151):
            key = issue("星辰", n)
            if n % 2:
                db.execute("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,?)", (uid, key, n))
            if n in (10, 99, 112):
                db.execute("INSERT INTO progress(user_id,book,page,offset,revision,updated_at) VALUES(?,?,2,0,1,?)", (uid, key, n))
            if n in (13, 65):
                db.execute("INSERT INTO shelf_marks VALUES(?,?,?,1)", (uid, key, "reading" if n == 13 else "finished"))
    with serve(root, host) as (guest, _):
        a.base = guest.base
        single = expand(a.call(SHORT))
        assert len(single["series"][0]["chapters"]) == 150 and not single.get("summarized")
    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        for n in range(1, 101):
            issue("双版", n)
            shared = issue("共用", n)
        issue("双版", 57, "附录")
        db.execute("INSERT INTO locations VALUES(?,?)", ("别册/第1话.cbz", shared))
        issue("别册", 2)
    with serve(root, host) as (guest, _):
        a.base = guest.base
        for mode in ("list", "covers"):
            data = expand(a.call(SHORT+"&shelfMode="+mode))
            groups = {g["folder"]: g for g in data["series"]}
            assert {name for name, g in groups.items() if "summary" in g} == {"星辰"}
            assert len(groups["双版"]["chapters"]) == 101 and len(groups["共用"]["chapters"]) == 100
            series = groups["星辰"]
            stats = series["summary"]
            assert stats["onShelf"] == 75 and stats["completed"] == 1
            assert stats["gaps"] == {"first": 0, "count": 107}
            assert stats["shelfGaps"] == {"first": 0, "count": 53}
            row, = data["shelfWindow"]["rows"]
            assert row["key"] == "series/星辰"
            selected = [series["chapters"][i]["number"] for i in row["subset"]]
            assert 99 in selected and 112 not in selected and all(n % 2 for n in selected)
            assert len(expand(a.call(directory(series)))["books"]) == 150
        print("PASS partial shelf, manual marks, solo, duplicate numbers and shared IDs")


def scanned(root, serve, host):
    prepare(root, 136)
    (root/"books"/"新书.txt").write_text("第一章\n山间夜雨。" * 30, encoding="utf8")
    login = dict(name="sample", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        a = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not a.call("/books/scan", "POST", timeout=90)["failed"]
        group, = a.call("/comic-series")
        paths = {c["number"]: "/books/"+c["book"] for c in group["chapters"]}
        for i in (1, 16, 38):
            a.call(paths[i]+"/progress", "PUT", dict(page=1, revision=0))
        for i in (5, 14, 38):
            a.call(paths[i]+"/shelf", "PUT", dict(on=True), status=204)
        initial, = expand(a.call(SHORT))["series"]
        a.call(paths[46]+"/shelf", "PUT", dict(on=True), status=204)
        a.call(directory(initial), status=409)
        short, = expand(a.call(SHORT))["series"]
        stats = short["summary"]
        assert stats["count"] == 136 and stats["onShelf"] == 4
        assert stats["gaps"]["count"] == 35 and stats["shelfGaps"] == {"count": 2, "first": 5}
        assert stats["history"] == 3 and stats["pages"] == 406
        with browser_session(guest.base, root, login["password"]) as run:
            out = run(Path(__file__).with_name("home_comic_summary_browser.cjs")).split("### Ran Playwright code")[0]
            assert "summaryOK" in out, out[:320]
            print(out[:270])
        assert a.call(paths[108])["revision"] > 0
        assert all(b["onShelf"] for b in a.call("/books") if b["format"] != "txt")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--host", type=Path)
    group.add_argument("--image")
    args = parser.parse_args()
    for test in (large, scanned, variants):
        with tempfile.TemporaryDirectory() as folder:
            test(Path(folder), windows_host if args.host else docker_host, args.host or args.image)
