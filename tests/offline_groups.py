"""Verify scoped offline groups against real local book, comic and media copies."""
import argparse
from contextlib import contextmanager
from pathlib import Path
import secrets
import subprocess
import tempfile

from browser_session import browser_session
from notebook import Client, instance
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_downloads import contents
from windows_home import prepare
from windows_organizer_all import ROUTE, change


@contextmanager
def docker_host(root, image, setup=False):
    with instance(root, image, audio=True, videos=True) as (guest, tag):
        code = subprocess.check_output(["docker", "exec", tag, "reader-rs-server", "setup-code"],
                                       text=True).strip() if setup else ""
        yield guest, code


def exercise(root, args):
    prepare(root, args.ffmpeg)
    (root / "books/山间小路.txt").write_text("第一章 风起\n"+"走过山间的小路。\n"*120, encoding="utf8")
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
        owner = shelf["owner"]
        row = {i["title"]: dict(kind=i["kind"], id=i["id"]) for i in shelf["files"]}
        row["话1"], row["话2"] = row["第001话"], row["第002话"]
        for kind, name, titles in [
            ("folder", "随身", ["林间手记", "话1", "第一章", "第二章"]),
            ("folder", "夜航", ["林间手记", "山河纪行"]),
            ("tag", "出游", ["潮声", "山河纪行"]),
            ("tag", "归档", ["山间小路", "话2", "第二章"]),
            ("tag", "未下载分组", ["第三章"]),
        ]:
            shelf = change(client, ROUTE, shelf, op="create", category=kind, name=name,
                           files=[row[title] for title in titles])

        path = "/me/organizer/copies"
        query = dict(owner=owner, items=[row["林间手记"], row["潮声"]])
        guest.call(path, "POST", query, 401)
        member.call(path, "POST", query, 409)
        mine = member.call(path, "POST", dict(query, owner=member.call(ROUTE)["owner"]))
        assert not mine["groups"] and not any(i["groups"] or i["hidden"] for i in mine["items"])
        client.call(path, "POST", dict(query, items=query["items"]*2), 400)
        client.call(path, "POST", dict(query, items=[dict(kind="books", id=str(i)) for i in range(257)]), 400)
        client.call(path, "POST", dict(query, revision="stale"), 409)
        data = client.call(path, "POST", query)
        assert {g["name"] for g in data["groups"]} == {"随身", "夜航", "出游"}
        assert data["revision"] == shelf["revision"] and len(data["items"][0]["groups"]) == 2
        assert all(set(i) == {"kind", "id", "hidden", "groups"} for i in data["items"])
        print("PASS requested IDs only, membership overlap, account boundary and stale batch rejection")
        missing = [dict(kind=k,id="missing") for k in ["music","books","videos","audiobooks"]]
        check = client.call(path+"?availability=1", "POST", dict(query,items=query["items"]+missing))
        assert [i["available"] for i in check["items"]] == [True]*len(query["items"])+[False]*4
        assert all("available" not in i for i in data["items"])
        visibility = path+"?visibility=1"
        tag = next(g["id"] for g in data["groups"] if g["name"] == "出游")
        folder = next(g["id"] for g in data["groups"] if g["name"] == "夜航")
        single = dict(file=row["潮声"], hidden=True)
        whole = dict(tag=tag, hidden=True)
        batch = dict(owner=owner, revision=data["revision"], changes=[single, whole])
        guest.call(path, "PUT", batch, 401)
        member.call(path, "PUT", batch, 409)
        for bad in [single, dict(tag=folder, hidden=True),
                    dict(file=dict(kind="books", id="missing"), hidden=True)]:
            client.call(path, "PUT", dict(batch, changes=[single, bad]), 400)
            unchanged = client.call(visibility, "POST", query)
            assert unchanged["revision"] == batch["revision"] and not unchanged["items"][1]["hidden"]
        committed = client.call(path, "PUT", batch)
        client.call(path, "PUT", batch, 409)
        both = client.call(visibility, "POST", query)
        assert both["revision"] == committed["revision"] and both["items"][1]["individual"]
        assert next(g for g in both["groups"] if g["id"] == tag)["hidden"]
        undone = client.call(path, "PUT", dict(batch, revision=committed["revision"],
                                               changes=[dict(single, hidden=False)]))
        remaining = client.call(visibility, "POST", query)["items"][1]
        assert remaining["hidden"] and not remaining["individual"]
        client.call(path, "PUT", dict(batch, revision=undone["revision"], changes=[dict(whole, hidden=False)]))
        assert not client.call(visibility, "POST", query)["items"][1]["hidden"]
        print("PASS atomic file/tag visibility, rollback, independent causes and version guards")
        directory = path+"?directory=1&visibility=1"
        current = client.call(directory, "POST", query)
        assert "directory" not in data
        assert {g["name"] for g in current["directory"]} == {"随身", "夜航", "出游", "归档", "未下载分组"}
        peer_state = member.call(ROUTE)
        assert member.call(directory, "POST", dict(query, owner=peer_state["owner"]))["directory"] == []
        group = -9007199254740991
        create = dict(create=group, category="folder", name="测试分组")
        link = dict(file=row["林间手记"], group=group, member=True)
        save = dict(owner=owner, revision=current["revision"], changes=[create, link])
        for invalid in [[dict(create, create=-2)], [dict(create, name="随身")], [create, link, link],
                        [create, dict(link, file=dict(kind="books", id="missing"))]]:
            client.call(path, "PUT", dict(save, changes=invalid), 400)
        assert client.call(directory, "POST", query) == current
        applied = client.call(path, "PUT", save)
        client.call(path, "PUT", save, 409)
        member.call(path, "PUT", dict(owner=peer_state["owner"], revision=peer_state["revision"],
                                     changes=[link]), 400)
        notes = client.call("/me/notebook/books?space="+str(group))
        assert [b["id"] for b in notes["books"]] == [row["林间手记"]["id"]]
        client.call("/me/notebook/books?space=-2", status=400)
        state = client.call("/me/organizer?page=0&space=folder&group="+str(group))
        assert state["revision"] == applied["revision"] and len(state["files"]) == 1
        state = change(client, ROUTE, state, op="membership", group=group, files=[row["林间手记"]], add=False)
        state = change(client, ROUTE, state, op="create", category="folder", name="空文件夹")
        assert next(g for g in state["groups"] if g["name"] == "空文件夹")["id"] > 0
        print("PASS offline creation, file and folder IDs, scoped notes, peer isolation and replay")
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("offline_groups_browser.cjs"))
            assert "copyGroupsOK" in report.split("### Ran Playwright code")[0], report[:330]
        assert contents(root) == originals
        assert not member.call(ROUTE)["groups"]
        print("PASS visibility, offline tag and folder membership, rename, concurrent creation and new login")
    with serve(root, args.host or args.image) as (guest, _):
        client.base = guest.base
        cache = client.call(path, "POST", dict(owner=owner, items=[row["话2"], row["第一章"]]))
        assert cache["items"][0]["hidden"] and not cache["items"][1]["hidden"]
        again = client.call(directory, "POST", query)
        mapping = {g["id"]: g["name"] for g in again["directory"]}
        assert {mapping[g] for g in again["items"][0]["groups"]} == {"随身", "早班车", "散步"}
        assert {mapping[g] for g in again["items"][1]["groups"]} == {"出游", "河边散步"}
        assert client.call("/books/"+row["林间手记"]["id"])["revision"] > 0
        print("PASS hidden tag and synchronized offline position after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
