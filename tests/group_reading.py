"""Read real scanned books and comics in a personal folder with the packaged services."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from comic_groups import picture
from comic_series import docker_host
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change, route


def prepare(root):
    folder = root / "books/山行"
    folder.mkdir(parents=True)
    for i in range(1, 4):
        with ZipFile(folder / f"第{i}话.cbz", "w") as comic:
            for page in range(2):
                comic.writestr(f"{page}.png", picture(40*i+page))
    for n in range(1, 51):
        text = f"第一章 行走{n}\n第{n}篇短文，山谷和树。\n"
        if n == 47:
            text += "第二章 登高\n" + "窗前的月光洒到青石板上。\n" * 80 + "第三章 归途\n山间夜色。"
        (root / "books" / f"小记{n}.txt").write_text(text, "utf8")


def setup(guest, code, login):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    report = client.call("/books/scan", "POST")
    assert report["failed"] == 0, report
    items = client.call(ROUTE)
    names = {f"小记{i}" for i in range(1, 51)} | {f"第{i}话" for i in range(1, 4)}
    by_name = {item["title"]: item["id"] for item in items["files"] if item["title"] in names}
    assert by_name.keys() == names, (names - by_name.keys(), [f["title"] for f in items["files"][-5:]])
    outside = by_name["第2话"]
    refs = [dict(kind="books", id=k) for k in by_name.values() if k != outside]
    group = change(client, ROUTE, items, op="create", category="folder", name="随身读",
                   files=refs)["groups"][0]["id"]
    tag = [dict(kind="books", id=by_name[f"小记{i}"]) for i in [3, 1, 2]]
    change(client, ROUTE, client.call(ROUTE), op="create", category="tag", name="小品", files=tag)
    comic = "/books/" + by_name["第3话"]
    client.call(comic+"/progress", "PUT", dict(page=1, offset=0, revision=0))
    story = "/books/" + by_name["小记47"]
    chapter = next(c for c in client.call(story)["toc"] if c["title"] == "第二章 登高")
    client.call(story+"/progress", "PUT", dict(page=chapter["page"], offset=100, revision=0))
    return client, by_name, group


def exercise(root, serve, host):
    prepare(root)
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        client, ids, group = setup(guest, code, login)
        client.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        view = dict(space="folder", group=group, order="title", page=0)
        result = client.call(route(**view))
        assert result["readable"] == 52 and not result["playable"]
        scope = dict(owner=result["owner"], snapshot=result["snapshot"], view=view, exclude=True, items=[])
        url = "/me/organizer/playback"
        body = dict(scope=scope, index=47)
        guest.call(url, "POST", body, 401)
        member.call(url, "POST", body, 409)
        plan = client.call(url, "POST", body)
        assert plan["books"] == 52 and len(plan["reading"]) == 11
        assert [b["index"] for b in plan["reading"]] == list(range(41, 52))
        assert all(b["row"] == b["index"] for b in plan["reading"])
        omit = dict(kind="books", id=plan["reading"][6]["id"])
        subset = client.call(url, "POST", dict(body, scope=dict(scope, items=[omit])))
        assert subset["books"] == 51 and subset["reading"][6]["row"] == 48
        assert not any(b["id"] == omit["id"] for b in subset["reading"])
        starts = "/me/organizer/starts"
        query = dict(scope=scope, kind="books", q="", page=0)
        guest.call(starts, "POST", query, 401)
        member.call(starts, "POST", query, 409)
        client.call(starts, "POST", dict(query, q="a"*121), 400)
        listed = client.call(starts, "POST", query)
        assert listed["total"] == 52 and len(listed["rows"]) == plan["startPageSize"] == 24
        assert listed["rows"][0]["index"] == 0
        assert listed["recent"]["title"] in ("小记47", "第3话")
        tail = client.call(starts, "POST", dict(query, page=2))
        assert [r["index"] for r in tail["rows"]] == [48, 49, 50, 51]
        assert client.call(starts, "POST", dict(query, page=4294967295))["rows"] == []
        query["scope"] = dict(scope, items=[dict(kind="books", id=ids["小记47"])])
        hits = client.call(starts, "POST", dict(query, q="小记 4"))
        assert hits["recent"] is None and all(r["title"] != "小记47" for r in hits["rows"])
        assert next(r for r in hits["rows"] if r["title"] == "小记48")["index"] == 46
        assert client.call(starts, "POST", dict(query, q="第2话"))["total"] == 0
        print("PASS bounded reading window, paged start search, exclusions and private account")
        with browser_session(guest.base, root, login["password"]) as run:
            out = run(Path(__file__).with_name("group_reading_browser.cjs"))
            assert "readingListOK" in out.split("### Ran Playwright code")[0], out[:330]
        assert not member.call(ROUTE)["groups"]
        print("PASS text and comics, strip, selection, book resume, stale list and return focus")
    with serve(root, host) as (guest, _):
        client.base = member.base = guest.base
        for name in ["第1话", "第3话", "小记1", "小记3"]:
            path = "/books/"+ids[name]
            assert client.call(path)["revision"] > 0
            assert member.call(path)["revision"] == 0
        assert client.call("/books/"+ids["第3话"])["page"] == 1
        story = client.call("/books/"+ids["小记47"])
        chapter = next(c for c in story["toc"] if c["title"] == "第二章 登高")
        assert story["page"] == chapter["page"] and story["offset"] > 0, (story["page"], story["offset"])
        assert client.call("/books/"+ids["第2话"])["revision"] == 0
        assert client.call("/books/"+ids["小记2"])["revision"] == 0
        print("PASS independent progress after restart and unselected books untouched")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), windows_host if args.host else docker_host, args.host or args.image)
