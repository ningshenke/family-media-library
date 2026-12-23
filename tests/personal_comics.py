"""Personal comic folders across shared paths, account boundaries and a rollback copy."""
import argparse
from pathlib import Path
import secrets
import sys
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from windows_comic_jackets import schema
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare
from windows_organizer_all import route, change

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_255_49 import rollback

GALLERY = "/comic-series?gallery=1"


def setup(root):
    auto = prepare(root, count=9, with_directory=True)
    for i, label in [(7, "散篇10"), (8, "散篇2")]:
        folder = root / "books" / f"卷{i}"
        folder.mkdir()
        (auto / f"第{i:03d}话.cbz").rename(folder / (label + ".cbz"))
    (root/"books"/"说明.txt").write_text("第一章 目录\n溪边的风。", encoding="utf8")


def lookup(user, name):
    return user.call("/library-search?" + urlencode(dict(q=name, kind="comics")))["groups"][0]["items"]


def exercise(root, args):
    setup(root)
    login = dict(name="馆员", password=secrets.token_hex(12))
    other = dict(name="家人", password=secrets.token_hex(12))
    with windows_host(root, args.old_host, setup=True) as (guest, code):
        a = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        a.call("/users", "POST", other)
        b = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        assert not a.call("/books/scan", "POST", timeout=90)["failed"]
        original, = a.call(GALLERY)
        ids = {c["number"]: c["book"] for c in original["chapters"]}
        a.call("/me/comic-jacket", "PUT", dict(original["jacket"], folder=original["folder"], book=ids[3]))
        saved = "/books/"+ids[3]
        a.call(saved+"/progress", "PUT", dict(page=1, revision=0, imageY=3200))
        a.call(saved+"/shelf", "PUT", dict(on=True), 204)
        schema(root, 69)
    with windows_host(root, args.host) as (guest, _):
        a.base = b.base = guest.base
        schema(root, 71)
        before = a.call(saved)
        data = a.call(route())
        assert data["manualComics"]
        books = {f["title"]: f["id"] for f in data["files"]}
        files = [dict(kind="books", id=x) for x in
                 [books["散篇10"], ids[2], ids[3], ids[4], books["散篇2"]]]

        def create(name, members, category="folder"):
            state = change(a, route(), a.call(route()), op="create", category=category, name=name, files=members)
            return next(g["id"] for g in state["groups"] if g["name"] == name)

        group = create("远山", files)
        view = route(space="folder", group=group)

        def edit(op, expected=200, **values):
            prior = a.call(view)
            result = change(a, view, prior, expected, op=op, group=group, **values)
            if expected != 200:
                assert a.call(view) == prior
            return result

        stale = a.call(view)
        change(guest, view, stale, 401, op="comicFolder", group=group, enabled=True)
        change(b, view, stale, 409, op="comicFolder", group=group, enabled=True)
        change(b, route(), b.call(route()), 400, op="comicFolder", group=group, enabled=True)
        result = edit("comicFolder", enabled=True)
        change(a, view, stale, 409, op="comicFolder", group=group, enabled=False)
        titles = [f["title"] for f in result["files"]]
        assert titles.index("散篇2") < titles.index("散篇10"), titles
        assert [f["issue"] for f in result["files"]] == [1,2,3,4,5]
        edit("moveIssue", 400, item=ids[3], position=6)
        edit("moveIssue", 409, item=ids[6], position=1)
        edit("rename", 400, name="错/误")
        edit("membership", 400, add=True, files=[dict(kind="books", id=books["说明"])])
        overlap = create("旅行", files)
        change(a, route(), a.call(route()), 409, op="comicFolder", group=overlap, enabled=True)
        result = edit("moveIssue", item=ids[3], position=1)
        order = [f["id"] for f in result["files"]]
        assert order[0] == ids[3] and all(overlap in f["groups"] for f in result["files"])
        extra = [dict(kind="books", id=ids[5])]
        result = edit("membership", add=True, files=extra)
        assert result["files"][-1]["issue"] == 6 and result["files"][-1]["id"] == ids[5]
        edit("membership", add=False, files=extra)
        live, = [g for g in a.call(GALLERY) if g["folder"].endswith("/远山")]
        assert [c["book"] for c in live["chapters"]] == order and live["jacket"]["book"] is None
        assert lookup(a, "远山")[0]["id"] == ids[3] and not lookup(b, "远山")
        assert b.call("/comic-series")[0]["chapters"] == original["chapters"]
        a.call("/me/comic-jacket", "PUT", dict(live["jacket"], folder=live["folder"], book=order[1]))
        edit("rename", name="江湖")
        tag = create("稍后", [dict(kind="books", id=order[1])], "tag")
        change(a, route(), a.call(route()), op="hideTag", group=tag, hidden=True)
        masked, = [g for g in a.call(GALLERY+"&offline=1") if g["folder"].endswith("/江湖")]
        assert [c["number"] for c in masked["chapters"]] == [1,3,4,5]
        assert masked["jacket"]["book"] is None and not lookup(a, "江湖 第2话")
        assert all(c["pages"] and c["format"] for c in masked["chapters"])
        assert not any(c["book"] == order[1] for g in a.call("/books?view=home")["series"] for c in g["chapters"])
        a.call("/me/comic-jacket", "PUT", dict(masked["jacket"], folder=masked["folder"], book=order[1]), status=409)
        others = [dict(kind="books", id=x) for x in order[2:]]
        for hidden in [True, False]:
            change(a, route(), a.call(route()), op="hide", files=others, hidden=hidden)
            if hidden:
                only, = [g for g in a.call(GALLERY) if g["folder"].endswith("/江湖")]
                assert [c["book"] for c in only["chapters"]] == [order[0]]
        change(a, route(), a.call(route()), op="hideTag", group=tag, hidden=False)
        (root/"books"/"卷7"/"散篇10.cbz").rename(root/"books"/"卷8"/"换名.cbz")
        (root / "books/卷7/相同内容.cbz").write_bytes((root / "books/卷8/换名.cbz").read_bytes())
        assert not a.call("/books/scan", "POST", timeout=90)["failed"]
        live, = [g for g in a.call(GALLERY) if g["folder"].endswith("/江湖")]
        assert live["jacket"]["book"] == order[1] and [c["book"] for c in live["chapters"]] == order
        assert all(a.call(saved)[k] == before[k] for k in ("page","imageY","revision"))
        print("PASS personal order, visibility, title search, jacket, multiple folders, move and stale writes",flush=True)

    copy = root / "rollback"
    rollback(root/"data/reader.sqlite3", copy/"data")
    with windows_host(copy, args.old_host) as (guest, _):
        a.base = guest.base
        schema(copy, 69)
        assert a.call(saved)["imageY"] == 3200
    with windows_host(copy, args.host) as (guest, _):
        a.base = guest.base
        schema(copy, 71)
        assert [f["id"] for f in a.call(view)["files"]] == order
    print("PASS 69 -> 71, old server on rollback copy, second upgrade",flush=True)
    with windows_host(root, args.host) as (guest, _):
        a.base = guest.base
        edit("comicFolder", enabled=False)
        restored, = a.call(GALLERY)
        assert restored["jacket"]["book"] == ids[3] and restored["chapters"] == original["chapters"]
        assert len(a.call(view)["files"]) == 5
        if args.browser:
            with browser_session(guest.base, root, login["password"]) as run:
                out = run(Path(__file__).with_name("personal_comics.cjs"))
                assert "personalComicsOK" in out.split("### Ran Playwright code")[0], out[:320]
            print("PASS phone and desktop personal comic folder", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", required=True, type=Path)
    p.add_argument("--old-host", required=True, type=Path)
    p.add_argument("--browser", action="store_true")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
