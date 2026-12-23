"""Select an entire filtered result safely across pages and concurrent rescans."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import secrets
import sqlite3
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home_history import seed
from windows_organizer_pages import ROUTE


def route(page=0, order="series", **scope):
    return ROUTE + "?" + urlencode(dict(page=page, order=order, **scope))


def change(client, path, before, status=200, **edit):
    return client.call(path, "PUT", dict(owner=before["owner"], revision=before["revision"], change=edit),
                       status, timeout=45)


def all_files(data, *omit):
    return {
        "snapshot": data["snapshot"], "except": [dict(kind=f["kind"], id=f["id"]) for f in omit]}


def add_media(db):
    for title, season, episode in [("夜色", 1, 2), ("启程", 2, 1), ("云海", 1, 10)]:
        vid = f"v{season}-{episode}"
        db.execute("INSERT INTO videos VALUES(?,?,'video/mp4',100)", (vid, title))
        db.execute("INSERT INTO video_files VALUES(?,?,1)", (vid+".mp4", vid))
        db.execute("""INSERT INTO video_recognition(video,file_title,series_key,series,season,episode)
                      VALUES(?,?,'trip','旅行',?,?)""", (vid, title, season, episode))
    for album, music in [("小径", 0), ("微风", 1)]:
        db.execute("INSERT INTO audio_books VALUES(?,?,?)", (album, album, album))
        if music:
            db.execute("INSERT INTO music_albums VALUES(?, '合成')", (album,))
        for i, title in enumerate(["夜色", "云海", "启程"]):
            key = f"a{music}-{i}"
            db.execute("""INSERT INTO audio_chapters(id,book,digest,path,title,mime,size,mtime_ns,
                          ordinal,available,is_music) VALUES(?,?,?,?,?,'audio/mpeg',10,0,?,1,?)""",
                       (key, album, key, key+".mp3", title, i, music))
            if music:
                db.execute("INSERT INTO music_tags VALUES(?,?)",
                           (key, json.dumps(dict(disc=[2, 1, 1][i], track=[2, 12, 2][i]))))


def exercise(root, args):
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    books, comics = seed(root, args.size, 241)
    scope = dict(kind="comics", q="山间游记")
    path = route(**scope)
    with windows_host(root, args.host) as (guest, _):
        client.base = member.base = guest.base
        guest.call(path, status=401)
        client.call(route(order="unknown"), status=400)
        before = client.call(path)
        assert before["total"] == 241 and len(before["files"]) == 48
        assert all(f["title"] == f"第{i+1}话" for i, f in enumerate(before["files"]))
        last = client.call(route(5, **scope))
        assert last["snapshot"] == before["snapshot"] and last["files"][0]["id"] == comics[-1][0]
        assert client.call(route(order="reverse", **scope))["files"][0]["title"] == "第241话"
        assert "snapshot" not in client.call(ROUTE + "?page=0")
        exceptions = [dict(kind="books", id=k) for k, _ in comics[:201]]
        for wrong, status in [(all_files(last, *exceptions), 400),
                              (all_files(last, dict(kind="books", id="private-only")), 400),
                              (all_files(last, last["files"][0], last["files"][0]), 400),
                              (all_files(member.call(path)), 409),
                              (all_files(client.call(route(kind="books"))), 409),
                              ([dict(kind="books", id=k) for k, _ in comics], 400)]:
            change(client, path, before, status, op="create", name="越界", category="tag", files=wrong)
            assert client.call(path) == before
        titles = ROUTE + "/copies?availability=1&titles=1"
        request = dict(owner=before["owner"], items=[dict(kind="books", id="private-only")])
        protected = client.call(titles, "POST", request)["items"][0]
        assert not protected["available"] and "title" not in protected
        request["owner"] = member.call(path)["owner"]
        personal = member.call(titles, "POST", request)["items"][0]
        assert personal["available"] and personal["title"] == "私人副本"
        print("PASS natural order, six pages, stale or invalid targets, private OPDS ID and title isolation")
        if args.browser:
            with browser_session(guest.base, root, login["password"]) as run:
                output = run(Path(__file__).with_name("organizer_all_browser.cjs"))
                assert "organizerAllOK" in output.split("### Ran Playwright code")[0], output[:350]
            print("PASS narrow and landscape views, exclusions, folder, tags, confirm, hide and restore")
        novels = route(kind="books")
        first = client.call(novels)
        assert first["total"] == args.size
        result = change(client, novels, first, op="create", category="folder", name="全部小说",
                        files=all_files(first, first["files"][0]))
        folder = next(g["id"] for g in result["groups"] if g["name"] == "全部小说")
        folder_path = route(space="folder", group=folder)
        group = client.call(folder_path)
        assert group["total"] == args.size - 1
        view = dict(space="folder", group=folder, order="series", page=0)
        batch = dict(owner=group["owner"], view=view, snapshot=group["snapshot"], exclude=True, items=[])
        offset, refs = 0, set()
        while offset is not None:
            page = client.call(ROUTE + "/downloads", "POST", dict(scope=batch, offset=offset))
            assert page["total"] == group["total"] and 0 < len(page["items"]) <= 512
            assert page["next"] in (None, offset + len(page["items"]))
            refs.update(item["id"] for item in page["items"])
            offset = page["next"]
        assert refs == {item[0] for item in books} - {first["files"][0]["id"]}
        removed = change(client, folder_path, group, op="membership", group=folder, add=False,
                         files=all_files(group))
        assert removed["total"] == 0 and client.call(novels)["total"] == args.size
        client.call(ROUTE + "/downloads", "POST", dict(scope=batch, offset=512), 409)
        print("PASS download manifest pages, excluded ID and stale continuation")
        assert not member.call(path)["groups"]
        # Changes by another device must invalidate the old bulk operation,
        # even when all the titles remain eligible under the same query.
        old = client.call(path)
        current = change(client, path, old, op="create", name="跨设备", category="tag",
                         files=all_files(old, *exceptions[:200]))
        tag = next(g["id"] for g in current["groups"] if g["name"] == "跨设备")
        assert client.call(route(space="tag", group=tag))["total"] == 41
        change(client, path, old, 409, op="hide", hidden=True, files=all_files(old))
        assert client.call(path) == current
        without_tag = change(client, path, current, op="hideTag", group=tag, hidden=True)
        assert without_tag["total"] == 200
        folder = change(client, path, without_tag, op="create", name="仅可见", category="folder",
                        files=all_files(without_tag))
        folder_id = next(g["id"] for g in folder["groups"] if g["name"] == "仅可见")
        previous = change(client, path, folder, op="hideTag", group=tag, hidden=False)
        assert previous["total"] == 241
        assert client.call(route(space="folder", group=folder_id))["total"] == 200
        assert not member.call(path)["groups"]
        print("PASS exception limit, stale revision and exclusion of personally hidden files")
        print("PASS all but one of", args.size, "novels, remove from folder without moving originals")

    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        # Same count, same names, different content in the final issue.
        db.execute("INSERT INTO books VALUES('new-issue','第241话','cbz',5)")
        db.execute("UPDATE locations SET book='new-issue' WHERE book=?", (comics[-1][0],))
        db.execute("UPDATE books SET title='特别篇' WHERE id=?", (comics[1][0],))
        for i, n in enumerate([3, 1, 2]):
            db.execute("UPDATE book_embedded SET fields=? WHERE book=?",
                       (json.dumps(dict(series="山野", seriesIndex=n)), books[i][0]))
        add_media(db)

    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base
        fresh = client.call(path)
        assert fresh["total"] == previous["total"] and fresh["revision"] == previous["revision"]
        assert fresh["snapshot"] != previous["snapshot"]
        change(client, path, previous, 409, op="hide", hidden=True, files=all_files(previous))
        assert client.call(path) == fresh
        assert fresh["files"][1]["title"] == "特别篇"
        for kind, expected in [("videos", ["v1-2", "v1-10", "v2-1"]),
                               ("music", ["a1-2", "a1-1", "a1-0"]),
                               ("audiobooks", ["a0-0", "a0-1", "a0-2"])]:
            assert [f["id"] for f in client.call(route(kind=kind))["files"]] == expected
        assert [f["id"] for f in client.call(route(kind="books", q="山野"))["files"]] == [
            books[i][0] for i in [1, 2, 0]]
        print("PASS same-count rescan rollback, series index, edited comic title, seasons and audio order")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--size", type=int, default=10000)
    parser.add_argument("--browser", action="store_true")
    args = parser.parse_args()
    assert args.size >= 250
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), args)
