"""Check mixed personal downloads, access, range resumption and original files."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_downloads import contents
from windows_group_playback import selection
from windows_home import prepare, sample
from windows_organizer_all import ROUTE, change, route


def exercise(root, args):
    prepare(root, args.ffmpeg)
    (root / "music/港湾/潮声.wav").write_bytes(sample(184))
    for n in range(50):
        (root / "books" / f"随笔 {n}.txt").write_text(f"第一章 样本 {n}\n" + "风吹过枝叶。" * 80, "utf8")
    originals = contents(root)
    login = dict(name="sample", password=secrets.token_hex(12))
    peer = dict(login, name="second")
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", peer)
        member = Client(guest.base, guest.call("/auth/login", "POST", peer)["token"])
        for kind in ("books", "music", "audiobooks"):
            client.call("/"+kind+"/scan", "POST")
        scan_video(client)
        shelf = client.call(ROUTE)
        rows = {i["title"]: dict(kind=i["kind"], id=i["id"]) for i in shelf["files"]}
        mixed = ["林间手记", "第001话", "潮声", "第一章", "山河纪行"]
        for category, name, titles in [
            ("folder", "随身", mixed + ["第002话", "第二章"]),
            ("folder", "夜航", ["林间手记", "林间"]),
            ("tag", "出游", ["潮声", "林间"]),
            ("tag", "归档", ["第002话"]),
        ]:
            shelf = change(client, ROUTE, shelf, op="create", category=category, name=name,
                           files=[rows[title] for title in titles])
        groups = {i["name"]: i["id"] for i in shelf["groups"]}
        path = ROUTE + "/downloads"
        stale = selection(client, groups["随身"])
        shelf = change(client, ROUTE, shelf, op="hideTag", group=groups["归档"], hidden=True)
        change(client, ROUTE, shelf, op="hide", hidden=True, files=[rows["第二章"]])
        client.call(path, "POST", dict(scope=stale, offset=0), 409)
        query = dict(scope=selection(client, groups["随身"]), offset=0)
        guest.call(path, "POST", query, 401)
        member.call(path, "POST", query, 409)
        def preview(exclude, names, status=200):
            scope = dict(query["scope"], exclude=exclude, items=[rows[n] for n in names])
            return client.call(path, "POST", dict(scope=scope, offset=0), status)
        preview(False, ["林间"], 409)
        preview(True, ["第002话"], 409)
        preview(False, ["第一章"]*2, 400)
        assert preview(False, ["潮声"])["total"] == 1
        assert preview(True, ["潮声"])["total"] == 4
        reply = client.call(path, "POST", query)
        assert reply["total"] == 5 and reply["next"] is None
        assert [m["id"] for m in client.call(path, "POST", dict(query, offset=2))["items"]] == [
            m["id"] for m in reply["items"][2:]]
        assert {i["title"] for i in reply["items"]} == set(mixed)
        assert sum(bool(i.get("comic")) for i in reply["items"]) == 1, reply
        # The reading list retains the mixed folder scope. Its download
        # preview must expose just the two books, in their original order.
        only_books = [m for m in reply["items"] if m["kind"] == "books"]
        assert len(only_books) == 2
        run_path = ROUTE + "/reading"
        owner = query["scope"]["owner"]
        saved = client.call(run_path, "POST", dict(owner=owner, revision="", change=dict(
            op="remember", scope=query["scope"], index=0, book=only_books[0]["id"])))
        ref = dict(owner=owner, revision=saved["revision"])
        result = client.call(path, "POST", dict(reading=ref, offset=0))
        assert result["items"] == only_books and result["readingGroup"] == groups["随身"]
        client.call(run_path, "POST", dict(**ref, change=dict(op="forget")))
        client.call(path, "POST", dict(reading=ref, offset=0), 409)
        print("PASS reading downloads exclude unselected music, video and audiobook in mixed folder")
        assert all(i.get("bytes", 0) > 0 and groups["随身"] in i["groups"] and
                   "path" not in i and "url" not in i for i in reply["items"]), reply
        assert client.call(route())["groupDownloads"]
        copies = ROUTE + "/copies?availability=1"
        labels = dict(owner=query["scope"]["owner"], items=[rows[n] for n in mixed + ["第002话", "第二章"]]
                      + [dict(kind="books", id="missing")])
        assert all("title" not in i for i in client.call(copies, "POST", labels)["items"])
        guest.call(copies + "&titles=1", "POST", labels, 401)
        member.call(copies + "&titles=1", "POST", labels, 409)
        response = client.call(copies + "&titles=1", "POST", labels)["items"]
        assert [i.get("title") for i in response] == mixed + [None, None, None]
        assert all("title" not in i for i in response[-3:])
        print("PASS account isolation, stale view, exclusion, per-file and tag hiding, sizes and order")
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("group_downloads.cjs"))
            assert "groupDownloadOK" in report.split("### Ran Playwright code")[0], report[:330]
        assert contents(root) == originals and not member.call(ROUTE)["groups"]
        print("PASS mixed folder, filters, pause, hold after remote hide, range resume, offline, duplicates, tag and all pages")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
