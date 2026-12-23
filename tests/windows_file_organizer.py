"""Exercise account-private views over an existing household, then round-trip a backup."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import secrets
import sqlite3
import sys
import tempfile
from urllib.parse import quote

from windows_home import Client, browser_session, prepare, seed, windows_host
from windows_home_layout import state, HOME

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_255_20 import rollback

ROUTE = "/me/organizer"


def exercise(root, args):
    film = prepare(root, args.ffmpeg.resolve(), illustrated=True)
    login = dict(name="馆员", password=secrets.token_hex(14))
    second = dict(name="家人", password=secrets.token_hex(14))
    with windows_host(root, args.old_host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", second)
        member = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])
        seed(admin, film)
    before = state(root)
    with windows_host(root, args.host) as (guest, _):
        member.base = admin.base = guest.base
        guest.call(ROUTE, status=401)
        data = admin.call(ROUTE)
        other = member.call(ROUTE)
        assert data["layout"] == "grid" and not data["groups"]
        assert {f["kind"] for f in data["files"]} == {"books", "music", "audiobooks", "videos"}
        assert data["files"] == other["files"] and data["owner"] != other["owner"]

        def change(op, status=200, **fields):
            nonlocal data
            payload = dict(owner=data["owner"], revision=data["revision"], change=dict(op=op, **fields))
            result = admin.call(ROUTE, "PUT", payload, status)
            if status == 200:
                data = result
            else:
                assert admin.call(ROUTE) == data

        def group(name, category="tag"):
            change("create", name=name, category=category)
            return next(g["id"] for g in data["groups"] if g["name"] == name)

        original = dict(owner=data["owner"], revision="", change=dict(op="layout", layout="list"))
        first, second = group("晚间"), group("收藏")
        a, b = group("周末", "folder"), group("旅途", "folder")
        admin.call(ROUTE, "PUT", original, 409)
        member.call(ROUTE, "PUT", original, 409)
        member.call(ROUTE, "PUT", dict(original, owner=other["owner"], change=dict(op="remove", group=a)), 400)
        change("hideTag", 400, group=a, hidden=True)
        change("create", 409, category="tag", name=" 晚间 ")
        change("rename", 409, group=first, name="收藏")
        change("rename", group=a, name="周末放映")
        files = [dict(kind=f["kind"], id=f["id"]) for f in data["files"]]
        change("hide", 400, hidden=True, files=files + [dict(kind="books", id="missing")])
        change("hide", 400, hidden=True, files=[])
        for g in [first, second, a, b]:
            change("membership", group=g, files=files, add=True)
        assert all(set(f["groups"]) == {first, second, a, b} for f in data["files"])
        # A second sign-in keeps the same personal folders. Files added to
        # a hidden tag later must disappear there too, even after a layout change.
        other_device = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        target = next(f for f in data["files"] if f["title"] == "青鸟")
        key = dict(kind=target["kind"], id=target["id"])
        query = "/library-search?withComics=true&q=" + quote(target["title"])

        def found(session):
            return target["title"] in json.dumps(session.call(query), ensure_ascii=False)

        change("membership", group=first, files=[key], add=False)
        change("hideTag", group=first, hidden=True)
        assert found(other_device)
        change("layout", layout="details")
        change("membership", group=first, files=[key], add=True)
        assert other_device.call(ROUTE) == data and not found(other_device)
        assert member.call(ROUTE) == other and found(member)
        change("layout", layout="grid")
        change("hideTag", group=second, hidden=True)
        change("hideTag", group=first, hidden=False)
        assert len(member.call("/books")) and member.call(ROUTE) == other
        assert not admin.call("/books") and not admin.call("/comic-series?gallery=1")
        assert not admin.call("/videos") and not admin.call("/music/albums")["albums"]
        assert not admin.call("/audiobooks")["books"]
        assert not admin.call("/music/lists/queue")["tracks"]
        assert all(x["count"] == 0 for x in admin.call("/music/lists")["lists"])
        assert not admin.call("/library/browse")["entries"]
        hidden = json.dumps([admin.call(x) for x in [HOME, "/home/arrivals", "/watch-history"]])
        assert all(f["id"] not in hidden for f in files)
        for name in ["青鸟", "山河纪行", "林间", "山居笔记", "云海行舟"]:
            url = "/library-search?withComics=true&q=" + quote(name)
            assert name in json.dumps(member.call(url), ensure_ascii=False), name
            assert name not in json.dumps(admin.call(url), ensure_ascii=False)
        change("hide", hidden=True, files=[key])
        change("remove", group=second)
        assert not found(other_device) and found(member)
        change("membership", group=a, files=files, add=False)
        assert all(set(f["groups"]) == {first, b} for f in data["files"])
        assert sum(f["hidden"] for f in data["files"]) == 1
        change("hide", hidden=False, files=[key])
        assert found(other_device) and other_device.call(ROUTE) == data
        print("PASS second login, new tag members, independent recovery and shared view", flush=True)
        for g in [a, b, first]:
            change("remove", group=g)
        assert data["files"] == other["files"]
        assert len(admin.call("/music/lists/queue")["tracks"]) == 2
        assert before == state(root)
        print("PASS private groups, stale edits, atomic batches, overlapping hides, home, galleries, search", flush=True)
        if not args.api_only:
            with browser_session(guest.base, root, login["password"]) as run:
                result = run(Path(__file__).with_name("file_organizer_browser.cjs"))
                assert "organizerSaved" in result.split("### Ran Playwright code")[0], result[:350]
            assert member.call(ROUTE) == other
            print("PASS phone and desktop browser", flush=True)
        # Same physical content in a different folder must keep its group,
        # individual hide and reading position when the catalog is rescanned.
        data = admin.call(ROUTE)
        target = next(f for f in data["files"] if f["title"] == "青鸟")
        identity = dict(id=target["id"], kind="books")
        change("create", category="folder", name="移动检查", files=[identity])
        change("hide", hidden=True, files=[identity])
        prior = admin.call("/books/" + target["id"])
        moved = root / "books" / "归档"
        moved.mkdir()
        (root / "books" / "青鸟.txt").rename(moved / "青鸟新版文件名.txt")
        admin.call("/books/scan", "POST")
        data = admin.call(ROUTE)
        same = next(f for f in data["files"] if f["id"] == target["id"])
        group_id = next(g["id"] for g in data["groups"] if g["name"] == "移动检查")
        assert same["hidden"] and group_id in same["groups"]
        assert not any(f["id"] == target["id"] for f in admin.call("/books"))
        assert any(f["id"] == target["id"] for f in member.call("/books"))
        restored = admin.call("/books/" + target["id"])
        for field in ["page", "offset", "revision"]:
            assert prior[field] == restored[field]
        print("PASS rescan after path and name change retained ID, membership, hide and position", flush=True)
        change_data = admin.call(ROUTE)
    copy = root / "down"
    rollback(root / "data/reader.sqlite3", copy / "data")
    with windows_host(copy, args.old_host) as (guest, _):
        admin.base = guest.base
        assert admin.call("/books")
    with windows_host(copy, args.host) as (guest, _):
        admin.base = guest.base
        assert admin.call(ROUTE) == change_data
        with closing(sqlite3.connect(copy / "data/reader.sqlite3")) as db:
            assert db.execute("PRAGMA user_version").fetchone() == (71,)
    print("PASS organizer data after opening the rollback copy on 0.255.20 and upgrading to schema 71")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("host", "old-host", "ffmpeg"):
        parser.add_argument("--" + arg, required=True, type=Path)
    parser.add_argument("--api-only", action="store_true")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
