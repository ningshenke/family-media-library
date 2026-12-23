"""Move a mixed batch offline and verify actual memberships after reconnect."""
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
from windows_home import prepare
from windows_organizer_all import ROUTE, change

PATH = ROUTE + "/copies"


def exercise(root, args):
    prepare(root, args.ffmpeg)
    originals = contents(root)
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    second = dict(name="second", password=secrets.token_hex(12))
    with serve(root, target, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", second)
        peer = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])
        for kind in ("books", "music", "audiobooks"):
            client.call("/"+kind+"/scan", "POST")
        scan_video(client)
        state = client.call(ROUTE)
        rows = {f["title"]: dict(kind=f["kind"], id=f["id"]) for f in state["files"]}
        files = [rows[name] for name in ("林间手记", "第001话", "潮声", "第一章", "山河纪行")]
        for kind, name, members in [
            ("folder", "随身", files), ("folder", "夜航", [files[0], rows["林间"]]),
            ("folder", "空文件夹", None), ("folder", "收藏", files),
            ("tag", "出游", [files[2]]), ("folder", "手工合集", [rows["第002话"], rows["第003话"]])
        ]:
            state = change(client, ROUTE, state, op="create", category=kind, name=name, files=members)
        groups = {g["name"]: g["id"] for g in state["groups"]}
        source, dest = groups["随身"], groups["夜航"]
        state = change(client, ROUTE, state, op="comicFolder", group=groups["手工合集"], enabled=True)
        owner = state["owner"]
        client.call("/books/"+files[0]["id"]+"/progress", "PUT", dict(page=0, offset=12, revision=0))
        query = dict(owner=owner, items=files+[rows["林间"]])
        url = PATH+"?visibility=1&directory=1&transfers=1"
        before = client.call(url, "POST", query)
        assert before["folderMoves"] and "folderMoves" not in client.call(PATH, "POST", query)
        item = dict(transfer=source, into=dest, entries=files)
        edit = dict(owner=owner, revision=before["revision"], changes=[item])
        guest.call(PATH, "PUT", edit, 401)
        peer.call(PATH, "PUT", edit, 409)
        other = peer.call(ROUTE)
        peer.call(PATH, "PUT", dict(edit, owner=other["owner"], revision=other["revision"]), 400)
        extra = dict(file=files[0], hidden=True)
        draft = -9007199254740991
        for changes, status in [
            ([dict(item, into=source)], 400), ([dict(item, entries=[])], 400),
            ([dict(item, into=groups["出游"])], 400), ([dict(item, into=groups["手工合集"])], 400),
            ([dict(item, entries=files*41)], 400), ([dict(item, entries=files[:1]*2)], 400),
            ([dict(item, entries=[files[0], dict(kind="books", id="missing")])], 400),
            ([dict(item, into=draft, name="临时", entries=files+[rows["林间"]])], 409),
            ([item, dict(remove=dest)], 400), ([dict(remove=source), item], 400),
            ([item, dict(group=source, member=True, file=files[1])], 400),
            ([dict(group=dest, member=False, file=files[0]), item], 400),
            ([item, dict(file=files[0], hidden=False)], 400)
        ]:
            client.call(PATH, "PUT", dict(edit, changes=[extra]+changes), status)
            assert client.call(url, "POST", query) == before
        print("PASS legacy reads, owner, duplicate writes, mixed files, source guard and rollback")
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "folderMovesOK" in report, report[:380]
        client.call(PATH, "PUT", edit, 409)
        assert peer.call(ROUTE) == other
    with serve(root, target) as (guest, _):
        client.base = guest.base
        result = client.call(url, "POST", query)
        names = {g["name"]: g["id"] for g in result["directory"]}
        assert names["空文件夹"] != groups["空文件夹"] and names["归途"] < 0
        for n, row in enumerate(result["items"]):
            expected = {names["归途"] if n == 4 else dest}
            if n < 5:
                expected.add(groups["收藏"])
            if n == 2:
                expected.add(groups["出游"])
            assert set(row["groups"]) == expected and row["hidden"] == (n == 2)
        assert client.call("/books/"+files[0]["id"])["offset"] == 12
        assert contents(root) == originals
        print("PASS hidden tag, overlaps, progress, unaffected memberships and original bytes after restart")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    choice = p.add_mutually_exclusive_group(required=True)
    choice.add_argument("--host", type=Path)
    choice.add_argument("--image")
    p.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
