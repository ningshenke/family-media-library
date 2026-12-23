"""Offline gallery for the device's visible downloads, using synthetic media only."""
import argparse
import base64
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
            ("folder", "随身", files), ("folder", "书房", [text, comic]),
            ("folder", "剧场", [text, film]), ("folder", "收听", [audio]),
            ("folder", "轻装", [song, text]), ("tag", "私藏", [song, film]),
            ("tag", "留白", [song, audio]), ("tag", "慢读", [rows["青鸟"], text]),
            ("folder", "未下载分组", [rows["冬日来信"]]),
        ]:
            state = change(client, ROUTE, state, op="create", category=kind, name=name, files=members)
            ids[name] = next(g["id"] for g in state["groups"] if g["name"] == name)
        for name, item in [("随身", song), ("剧场", film), ("留白", None), ("慢读", rows["青鸟"])]:
            state = change(client, ROUTE, state, op="groupCover", group=ids[name],
                           mode="pick" if item else "icon", file=item)
        api = ROUTE + "/copies?visibility=1&directory=1&manage=1"
        query = dict(owner=state["owner"], items=files)
        guest.call(api+"&covers=1", "POST", query, 401)
        peer.call(api+"&covers=1", "POST", query, 409)
        legacy = client.call(api, "POST", query)
        assert all("coverFor" not in item for item in legacy["items"])
        assert all("iconOnly" not in g for g in legacy["directory"])
        current = client.call(api+"&covers=1", "POST", query)
        assert current["items"][3]["coverFor"] == [ids["随身"]]
        assert current["items"][2]["coverFor"] == [ids["剧场"]]
        assert [g["id"] for g in current["directory"] if g["iconOnly"]] == [ids["留白"]]
        assert rows["青鸟"]["id"] not in str(current) and "青鸟" not in str(current)
        assert not peer.call(api+"&covers=1", "POST", dict(query, owner=peer.call(ROUTE)["owner"]))["directory"]
        state = change(client, ROUTE, state, op="hideTag", group=ids["私藏"], hidden=True)
        private = client.call(api+"&covers=1", "POST", query)
        for row in private["items"][2:4]:
            assert row["hidden"] and "coverFor" not in row
        state = change(client, ROUTE, state, op="hideTag", group=ids["私藏"], hidden=False)
        video = "/offline/media/videos/"+film["id"]+"/art"
        guest.call(video, status=401)
        result = client.call(video)
        assert result["video"] == film["id"] and len(result["art"]) <= 131072
        assert base64.b64decode(result["art"], validate=True).startswith(bytes.fromhex("ffd8"))
        print("PASS legacy payload, ownership, scoped choices, inactive covers and bounded video art", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "offlineCoversOK" in report, report[:420]
        assert not peer.call(ROUTE)["groups"]
        assert contents(root) == originals
    with serve(root, target) as (guest, _):
        client.base = guest.base
        after = client.call(api+"&covers=1", "POST", query)
        current["items"][1]["coverFor"] = [ids["书房"]]
        assert after["items"] == current["items"]
        print("PASS offline gallery, local visibility, cleanup and original cover choices", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
