"""Personal directory artwork. Use disposable accounts, generated files and a rollback copy."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from urllib.request import Request
from zipfile import ZipFile

from browser_session import browser_session
from notebook import Client, HTTP
from offline_groups import docker_host
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_downloads import contents
from windows_home import prepare
from windows_organizer_all import ROUTE, change, route


def schema(root, version):
    path = root / "data/reader.sqlite3"
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        assert db.execute("PRAGMA user_version").fetchone() == (version,)
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert not db.execute("PRAGMA foreign_key_check").fetchall()


def art(client, path):
    req = Request(client.base + "/api/v1" + path, headers={"Authorization": "Bearer " + client.token})
    with HTTP.open(req, timeout=20) as reply:
        assert reply.status == 200 and reply.headers.get_content_type().startswith("image/"), path
        if path.startswith(ROUTE):
            assert "no-store" in reply.headers["Cache-Control"]
        return reply.read()


def exercise(root, args):
    prepare(root, args.ffmpeg, illustrated=True)
    with ZipFile(root / "books/云海行舟/第007话.cbz", "w") as pages:
        pages.write(root / "music/清晨/cover.png", "01.png")
    for i in range(51):
        (root / f"books/小记{i:02}.txt").write_text(f"第一章 远山{i}\n" + "月落乌啼。\n" * 30, encoding="utf8")
    originals = contents(root)
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    old = getattr(args, "old_host", None)
    login = dict(name="sample", password=secrets.token_hex(12))
    second = dict(login, name="second")
    path = route(space="folder")
    tags = route(space="tag")
    with serve(root, old or target, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", second)
        peer = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])
        for kind in ("books", "music", "audiobooks"):
            client.call("/"+kind+"/scan", "POST")
        scan_video(client)
        files = client.call(ROUTE)["files"]
        rows = {f["title"]: dict(kind=f["kind"], id=f["id"]) for f in files}
        ids = {}
        state = client.call(path)
        for kind, name, titles in [
            ("folder", "周末", ["林间手记", "山河纪行", "潮声", "第一章", "第001话", "第007话"]),
            ("folder", "待读", ["林间手记"]),
            ("folder", "书房", [f"小记{i:02}" for i in range(51)]),
            ("folder", "旅途", ["潮声"]),
            ("folder", "山居", ["第一章"]),
            ("folder", "新收藏", []),
            ("folder", "漫画集", ["第001话", "第007话"]),
            ("tag", "出游", ["山河纪行"]),
            ("tag", "静听", ["潮声", "第一章"]),
        ]:
            state = change(client, path, state, op="create", category=kind, name=name,
                           files=[rows[t] for t in titles] or None)
            ids[name] = next(g["id"] for g in state["groups"] if g["name"] == name)
    if old:
        schema(root, 72)
    group = ids["周末"]

    def cover(data, name="周末"):
        return data["groupCovers"][str(ids[name])]

    def url(data, name="周末"):
        return ROUTE + "/covers/" + str(ids[name]) + "/" + cover(data, name)["member"]["stamp"]

    def choose(state, title, status=200, name="周末"):
        return change(client, path, state, status, op="groupCover", mode="pick", group=ids[name], file=rows[title])

    with serve(root, target) as (guest, _):
        client.base = peer.base = guest.base
        state = client.call(path)
        assert cover(state, "新收藏") == {"mode": "auto"}
        assert cover(state)["mode"] == "auto"
        state = choose(state, "第001话")
        client.call(url(state), status=204)
        assert cover(state)["member"]["title"] == "第001话"
        for name, endpoint in [("第一章", "/audio-tracks/{}/cover"), ("潮声", "/audio-tracks/{}/cover"),
                               ("第007话", "/books/{}/cover"), ("山河纪行", "/videos/{}/poster")]:
            state = choose(state, name)
            assert cover(state)["mode"] == "pick" and cover(state)["member"]["id"] == rows[name]["id"]
            assert art(client, url(state)) == art(client, endpoint.format(rows[name]["id"]))
        video = url(state)
        guest.call(video, status=401)
        peer.call(video, status=404)
        change(peer, path, peer.call(path), 400, op="groupCover", mode="icon", group=group)
        choose(state, "林间", 409)
        change(client, path, state, 400, op="groupCover", mode="pick", group=group)
        stale = state
        state = change(client, path, state, op="hideTag", group=ids["出游"], hidden=True)
        choose(stale, "潮声", 409)
        choose(state, "山河纪行", 409)
        client.call(video, status=404)
        assert cover(state)["mode"] == "paused" and "山河纪行" not in str(state["groupCovers"])
        assert cover(client.call(tags), "出游") == {"mode": "auto"}
        assert next(g for g in state["groups"] if g["id"] == group)["count"] == 5
        state = change(client, path, state, op="hide", files=[rows["山河纪行"]], hidden=True)
        state = change(client, path, state, op="hideTag", group=ids["出游"], hidden=False)
        client.call(video, status=404)
        state = change(client, path, state, op="hide", files=[rows["山河纪行"]], hidden=False)
        assert cover(state)["mode"] == "pick" and url(state) == video
        state = choose(state, "潮声", name="旅途")
        sound = url(state, "旅途")
        state = change(client, path, state, op="membership", group=ids["旅途"], add=False, files=[rows["潮声"]])
        assert cover(state, "旅途") == {"mode": "auto"}
        client.call(sound, status=404)
        state = change(client, path, state, op="membership", group=ids["旅途"], add=True, files=[rows["潮声"]])
        assert cover(state, "旅途")["mode"] == "auto"
        move = dict(transfer=ids["旅途"], into=group, entries=[rows["潮声"]])
        state = choose(state, "潮声", name="旅途")
        client.call(ROUTE + "/copies?visibility=1&directory=1&transfers=1", "PUT",
                    dict(owner=state["owner"], revision=state["revision"], changes=[move]))
        state = client.call(path)
        assert cover(state, "旅途") == {"mode": "auto"}
        client.call(sound, status=404)
        assert url(state) == video
        state = change(client, path, state, op="comicFolder", group=ids["漫画集"], enabled=True)
        state = change(client, path, state, op="moveIssue", group=ids["漫画集"], item=rows["第007话"]["id"], position=1)
        assert cover(state, "漫画集")["member"]["id"] == rows["第007话"]["id"]
        assert peer.call(path)["groupCovers"] == {}
        print("PASS four image types, hidden tag + file, stale image, membership, conflict and ownership", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_suffix(".cjs"))
            assert "groupCoversOK" in output.split("### Ran Playwright code")[0]
        client.call(video, status=404)
        state = client.call(path)
        assert cover(state)["member"]["id"] == rows["潮声"]["id"]
        assert cover(state, "书房")["member"]["id"] == rows["小记50"]["id"]
        assert cover(client.call(tags), "静听") == {"mode": "icon"}
        assert not peer.call(path)["groups"]
    schema(root, 73)
    with serve(root, target) as (guest, _):
        client.base = guest.base
        assert client.call(path)["groupCovers"] == state["groupCovers"]
        assert cover(client.call(tags), "静听") == {"mode": "icon"}
        assert art(client, url(state))
        track = root / "music/港湾/潮声.wav"
        saved = track.with_suffix(".unavailable")
        track.rename(saved)
        try:
            client.call("/music/scan", "POST")
            assert cover(client.call(path))["mode"] == "paused"
            client.call(url(state), status=404)
        finally:
            saved.rename(track)
        client.call("/music/scan", "POST")
        assert cover(client.call(path)) == cover(state)
    assert originals == contents(root)
    print("PASS directory, modes, search, paging, restart and unchanged originals", flush=True)
    if old:
        restored = root / "copy"
        script = Path(__file__).resolve().parents[1] / "ops/rollback_to_0_255_86.py"
        subprocess.run([sys.executable, script, root / "data/reader.sqlite3", restored / "data"],
                       check=True, stdout=subprocess.DEVNULL)
        for name in ("books", "music", "videos", "audiobooks"):
            shutil.copytree(root / name, restored / name)
        schema(restored, 72)
        with serve(restored, old) as (guest, _):
            client.base = guest.base
            data = client.call(path)
            assert data["groups"] == state["groups"] and "groupCovers" not in data
            change(client, path, data, op="rename", group=group, name="休闲")
        with serve(restored, target) as (guest, _):
            client.base = guest.base
            assert client.call(path)["groupCovers"] == state["groupCovers"]
            assert cover(client.call(tags), "静听") == {"mode": "icon"}
        schema(restored, 73)
        schema(root, 73)
        print("PASS schema 72 to 73, rollback to 72, old host edit and re-upgrade", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    parser.add_argument("--old-host", type=Path)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
