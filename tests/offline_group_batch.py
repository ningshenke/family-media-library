"""Offline batch editing of personal labels and folders, undo and visibility."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_downloads import contents
from windows_home import prepare
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    prepare(root, args.ffmpeg, illustrated=True)
    with ZipFile(root / "books/远行.cbz", "w") as pages:
        pages.write(root / "music/清晨/cover.png", "01.png")
    originals = contents(root)
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    with serve(root, target, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        second = dict(login, name="second")
        client.call("/users", "POST", second)
        peer = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])
        for kind in ("books", "music", "audiobooks"):
            client.call("/"+kind+"/scan", "POST")
        scan_video(client)
        state = client.call(ROUTE)
        rows = {f["title"]: dict(kind=f["kind"], id=f["id"]) for f in state["files"]}
        files = [rows[n] for n in ("林间手记", "远行", "山河纪行", "潮声", "第一章")]
        text, comic, film, song, audio = files
        ids = {}
        for kind, name, members in [
            ("folder", "随身", files), ("folder", "书房", [text, comic]), ("tag", "旅途", [film, song]),
            ("folder", "收藏", [text, audio]), ("tag", "归档", [rows["青鸟"]]),
        ]:
            state = change(client, ROUTE, state, op="create", category=kind, name=name, files=members)
            ids[name] = next(g["id"] for g in state["groups"] if g["name"] == name)
        state = change(client, ROUTE, state, op="hideTag", group=ids["归档"], hidden=True)
        path = ROUTE + "/copies"
        query = dict(owner=state["owner"], items=files)
        api = path+"?directory=1&visibility=1"
        before = client.call(api, "POST", query)
        # Reject a contradictory pair before applying the changes.
        batch = dict(owner=state["owner"], revision=state["revision"], changes=[
            dict(group=ids["旅途"], member=True, file=text),
            dict(group=ids["旅途"], member=False, file=text)])
        client.call(path, "PUT", batch, 400)
        assert before == client.call(api, "POST", query)
        # A distinct missing target fails after the valid addition. Neither
        # the first membership nor its revision may remain committed.
        batch["changes"][1] = dict(group=123456789, member=True, file=film)
        client.call(path, "PUT", batch, 400)
        assert before == client.call(api, "POST", query)
        print("PASS duplicate pair rejection and rollback after missing group", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "offlineBatchOK" in report, report[:460]
        assert not peer.call(ROUTE)["groups"]
        assert contents(root) == originals
    with serve(root, target) as (guest, _):
        client.base = guest.base
        final = client.call(api, "POST", query)
        names = {g["id"]: g["name"] for g in final["directory"]}
        assert list(names.values()).count("假日") == list(names.values()).count("同行") == 1
        exact = [
            {"随身", "旅途", "收藏", "同行", "假日"},
            {"随身", "书房"},
            {"随身", "旅途", "收藏", "同行", "假日", "归档"},
            {"随身", "旅途"},
            {"随身", "收藏"},
        ]
        assert len(final["items"]) == len(exact)
        for i, result in enumerate(final["items"]):
            assert files[i]["id"] == result["id"] and files[i]["kind"] == result["kind"]
            assert result["hidden"] == (i == 2) and not result["individual"]
            assert {names[g] for g in result["groups"]} == exact[i]
        assert contents(root) == originals
        print("PASS offline group batch, undo, mixed membership, hidden subset, lost ack, "
              "account isolation, IDs and files after restart", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
