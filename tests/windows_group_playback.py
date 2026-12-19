"""Exercise ordered personal playlists using generated local audio and video."""
import argparse
import io
from pathlib import Path
import secrets
import subprocess
import tempfile

from PIL import Image

from browser_session import browser_session
from music_lists import detail, edit
from notebook import Client
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_home import prepare, sample
from windows_organizer_all import ROUTE, change, route


def generate(root, ffmpeg):
    prepare(root, ffmpeg)
    (root / "music/清晨/山外.wav").write_bytes(sample(37))
    for n in range(50):
        (root / "books" / f"片单附录 {n}.txt").write_text(f"第一章 样本 {n}\n" + "测试段落。" * 80, "utf8")
    for i in range(1, 4):
        frames = io.BytesIO()
        for j in range(15):
            Image.new("RGB", (240, 144), (60*i, j*15, 70)).save(frames, "JPEG")
        subprocess.run([ffmpeg, "-v", "error", "-f", "image2pipe", "-framerate", "1",
                        "-c:v", "mjpeg", "-i", "pipe:0", "-c:v", "libvpx",
                        str(root / f"videos/群山来信.S01E0{i}.webm")],
                       input=frames.getvalue(), check=True, timeout=30)


def setup(guest, code, login):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    scan_video(client)
    client.call("/music/scan", "POST")
    client.call("/books/scan", "POST")
    videos = client.call("/videos")
    second = next(v["id"] for v in videos if v.get("series") and v["series"]["episode"] == 2)
    first = next(v["id"] for v in videos if not v.get("series"))
    client.call("/videos/" + first + "/progress", "PUT", dict(positionMs=4000, durationMs=24000, revision=0))
    all_items = client.call(ROUTE)
    choices = [dict(kind=f["kind"], id=f["id"]) for f in all_items["files"]
               if f["id"] != second and f["title"] != "山外"
               and (f["kind"] in ("music", "videos") or f["title"].startswith("片单附录"))]
    assert len(choices) == 55
    group = change(client, ROUTE, all_items, op="create", category="folder", name="星期六",
                   files=choices[::-1])["groups"][0]["id"]
    return client, group, second


def selection(client, group, space="folder", **params):
    view = dict(space=space, group=group, page=0, order="series", **params)
    result = client.call(route(**view))
    return dict(owner=result["owner"], snapshot=result["snapshot"], view=view, exclude=True, items=[])


def exercise(root, args):
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    generate(root, args.ffmpeg.resolve())
    with windows_host(root, args.host, setup=True) as (guest, code):
        client, group, second = setup(guest, code, login)
        client.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        scope = selection(client, group)
        url = "/me/organizer/playback"
        request = dict(scope=scope, index=0)
        guest.call(url, "POST", request, 401)
        member.call(url, "POST", request, 409)
        preview = client.call(url, "POST", request)
        assert preview["videos"] == 3 and preview["music"] == 2
        assert preview["nearby"][0]["row"] == 0 and preview["nearby"][2]["row"] >= 48
        assert preview["firstSong"] == "林间" and second not in [f["id"] for f in preview["nearby"]]
        picks = client.call("/me/organizer/starts", "POST", dict(scope=scope, kind="videos", page=0, q=""))
        assert picks["total"] == 3 and picks["recent"]["position"] == 4000
        assert picks["recent"]["index"] == 0
        assert [r["title"] for r in picks["rows"]] == [r["title"] for r in preview["nearby"]]
        songs = client.call(route(space="folder", group=group, kind="music"))["files"]
        refs = [dict(kind="music", id=f["id"]) for f in songs]
        for exclude, items, count, first in [(True, refs[:1], 1, "潮声"), (False, refs[::-1], 2, "林间")]:
            plan = client.call(url, "POST", dict(request, scope=dict(scope, items=items, exclude=exclude)))
            assert plan["music"] == count and plan["firstSong"] == first
        client.call(url, "POST", dict(request, scope=dict(scope, items=[dict(kind="videos", id=second)])), 409)
        assert not detail(client)["tracks"]
        program = dict(organizer=dict(scope=scope, queueRevision=preview["queueRevision"]))
        edit(client, "queue", "add", track=refs[1]["id"])
        current = detail(client)
        client.call("/music/queue/play", "POST", program, 409)
        assert detail(client) == current
        program["organizer"]["queueRevision"] = current["revision"]
        client.call("/music/queue/play", "POST", dict(program, album="unrelated"), 400)
        assert detail(client) == current
        peer = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        tagged = change(peer, ROUTE, peer.call(ROUTE), op="create", category="tag", name="温习", files=refs[:1])
        tag = next(g["id"] for g in tagged["groups"] if g["name"] == "温习")
        subset = selection(client, tag, space="tag")
        one = client.call(url, "POST", dict(scope=subset, index=0))
        assert one["music"] == 1 and one["firstSong"] == "林间" and not one["videos"]
        hidden = change(peer, ROUTE, tagged, op="hideTag", group=tag, hidden=True)
        old = dict(organizer=dict(scope=subset, queueRevision=one["queueRevision"]))
        client.call("/music/queue/play", "POST", old, 409)
        client.call(url, "POST", request, 409)
        assert detail(client) == current
        change(peer, ROUTE, hidden, op="hideTag", group=tag, hidden=False)
        print("PASS ordering, selection, hidden tag, other member and queue conflict")
        with browser_session(guest.base, root, login["password"]) as run:
            out = run(Path(__file__).with_name("group_playback_browser.cjs"))
            assert "playlistOK" in out.split("### Ran Playwright code")[0], out[:360]
        assert [f["title"] for f in detail(client)["tracks"]] == ["林间", "潮声"]
        last = preview["nearby"][-1]["id"]
        assert all(v["id"] != last for v in client.call("/videos"))
        change(client, ROUTE, client.call(ROUTE), op="hide", hidden=False, files=[dict(kind="videos", id=last)])
        videos = {v["id"]: v["progress"] for v in client.call("/videos")}
        assert videos[second]["revision"] == 0
        for video in preview["nearby"]:
            assert videos[video["id"]]["positionMs"] > 0
        assert not member.call(ROUTE)["groups"]
        print("PASS cross-album playback, skip excluded episode, seek, stale selection and return to page two")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
