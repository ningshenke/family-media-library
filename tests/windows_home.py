"""Check the packaged server and home page against generated media only."""
import argparse
import hashlib
import io
from pathlib import Path
import secrets
import subprocess
import tempfile
from zipfile import ZipFile

from PIL import Image

from audio_uploads import sample
from browser_session import browser_session
from comic_series import pdf
from music_lists import detail, edit
from notebook import Client
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_offline_strip import landscape


def artworks(root):
    for i, name in enumerate(["videos/山河纪行-poster.png", "music/清晨/cover.png",
                              "music/港湾/cover.png", "audiobooks/山居笔记/folder.png"]):
        (root / name).write_bytes(landscape(3+i))
    with ZipFile(root / "books/云海行舟/封面.cbz", "w") as archive:
        archive.writestr("01.png", landscape(11))
    for i, name in enumerate(["夜航手札", "青鸟", "慢慢走", "远山", "冬日来信", "穿过四季的风"]):
        (root / "books" / (name + ".txt")).write_text(
            "第一章 " + name + "\n" + "沿着河岸，寻找远方的微光。\n" * (56+i), encoding="utf8")


def read_earlier(admin):
    admin.call("/books/scan", "POST")
    book = next(b for b in admin.call("/books") if b["title"] == "青鸟")
    admin.call("/books/" + book["id"] + "/progress", "PUT", dict(page=0, offset=0, revision=0))
    series, = admin.call("/comic-series")
    other = series["chapters"][1]["book"]
    admin.call("/books/" + other + "/progress", "PUT", dict(page=0, offset=0, revision=0))


def prepare(root, ffmpeg, *, illustrated=False):
    group = root / "books" / "云海行舟"
    group.mkdir(parents=True)
    (root / "books/林间手记.txt").write_text("第一章 林间\n" + "风穿过了枝叶。小船靠岸。\n" * 80,
                                         encoding="utf-8")
    if not illustrated:
        (group / "封面.pdf").write_bytes(pdf(.1))
    for index in range(1, 7):
        (group / f"第{index:03}话.pdf").write_bytes(pdf(.1 + index / 10))
    for i, name in enumerate(["潮声", "林间", "第一章", "第二章", "第三章"]):
        folder = root / ("music/港湾" if i == 0 else "music/清晨" if i == 1 else "audiobooks/山居笔记")
        folder.mkdir(parents=True, exist_ok=True)
        (folder / (name + ".wav")).write_bytes(sample(41 + i))
    (root / "music/清晨/林间.lrc").write_text("[00:05.00]清晨的鸟鸣", encoding="utf-8")
    # Also works with Playwright's small MJPEG/VP8-only ffmpeg distribution.
    clip = root / "videos/山河纪行.webm"
    clip.parent.mkdir()
    if illustrated:
        artworks(root)
    frames = io.BytesIO()
    for i in range(24):
        Image.new("RGB", (160, 90), (10*i, 154, 248-9*i)).save(frames, "JPEG")
    subprocess.run([ffmpeg, "-v", "error", "-f", "image2pipe", "-framerate", "1",
                    "-c:v", "mjpeg", "-i", "pipe:0", "-c:v", "libvpx", str(clip)],
                   input=frames.getvalue(), check=True, timeout=30)
    return hashlib.sha256(clip.read_bytes()).hexdigest()


def position(client, url, index, ms, duration):
    player = client.call(url)
    chapter = player["chapters"][index]["id"]
    client.call(url, "PUT", dict(chapter=chapter, positionMs=ms, durationMs=duration,
                                  revision=player["progress"]["revision"]))


def seed(client, film):
    read_earlier(client)
    group, = client.call("/comic-series")
    book = "/books/" + group["chapters"][2]["book"]
    client.call(book + "/progress", "PUT", dict(page=1, offset=0, revision=0))
    client.call(book + "/shelf", "PUT", dict(on=True), 204)
    scan_video(client)
    client.call("/videos/" + film + "/progress", "PUT",
                dict(positionMs=7000, durationMs=24000, revision=0))
    client.call("/audiobooks/scan", "POST")
    audio, = client.call("/audiobooks")["books"]
    grant = client.call("/audiobooks/" + audio["id"] + "/play", "POST")
    scoped = Client(client.base, grant["control"])
    position(scoped, "/listen", 0, 43000, 43000)
    item, = client.call("/home")["audio"]
    assert item["title"] == scoped.call("/listen")["chapters"][1]["title"]
    assert item["positionMs"] == item["durationMs"] == 0
    position(scoped, "/listen", 1, 11000, 44000)
    client.call("/music/scan", "POST")
    ids = {t["title"]: t["id"] for album in client.call("/music/albums")["albums"]
           for t in client.call("/music/albums/" + album["id"])["tracks"]}
    for name in ("林间", "潮声"):
        edit(client, "queue", "add", track=ids[name])
    queue = client.call("/music/queue/play", "POST", {})
    position(Client(client.base, queue["control"]), "/music/player", 0, 9000, 42000)
    return scoped


def exercise(args, root):
    film = prepare(root, args.ffmpeg, illustrated=True)
    login = dict(name="馆员", password=secrets.token_urlsafe(20))
    second = dict(name="家人", password=secrets.token_urlsafe(20))
    with windows_host(root, args.host, setup=True) as (guest, code):
        guest.call("/home", status=401)
        guest.call("/home/arrivals", status=401)
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", second)
        member = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])
        assert admin.call("/home/arrivals") == dict(music=[], audioBooks=[], videos=[])
        scoped = seed(admin, film)
        player = scoped.call("/listen")
        assert [c["title"] for c in player["chapters"]] == ["第一章", "第二章", "第三章"]
        assert player["progress"]["chapter"] == player["chapters"][1]["id"]
        assert player["progress"]["positionMs"] == 11000
        admin.call("/audiobooks/scan", "POST")
        again = scoped.call("/listen")
        assert again["chapters"] == player["chapters"] and again["progress"] == player["progress"]
        arrivals = admin.call("/home/arrivals")
        assert arrivals == member.call("/home/arrivals")
        assert [v["id"] for v in arrivals["videos"]] == [film]
        assert [a["count"] for a in arrivals["audioBooks"]] == [3]
        assert sorted(a["title"] for a in arrivals["music"]) == ["清晨", "港湾"]
        order = {b["id"]: b["libraryOrder"] for b in admin.call("/books")}
        admin.call("/books/scan", "POST")
        assert order == {b["id"]: b["libraryOrder"] for b in admin.call("/books")}
        assert len(set(order.values())) == len(order)
        assert member.call("/home") == dict(audio=[], videos=[])
        queue = detail(admin)
    with windows_host(root, args.host) as (guest, _):
        admin.base = member.base = scoped.base = guest.base
        home = admin.call("/home")
        assert [(a["queue"], a["positionMs"]) for a in home["audio"]] == [(True, 9000), (False, 11000)]
        assert home["videos"][0]["positionMs"] == 7000
        assert member.call("/home") == dict(audio=[], videos=[])
        print("PASS account isolation, chapter transition and progress after restart", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            assert "homeResumed" in run(Path(__file__).with_name("home_browser.cjs"))
        with browser_session(guest.base, root, login["password"]) as run:
            assert "miniPlayer" in run(Path(__file__).with_name("mini_player_browser.cjs"))
        assert detail(admin)["tracks"] == queue["tracks"]
        assert member.call("/home") == dict(audio=[], videos=[])
        print("PASS home playback, queue continuity, mini controls, comic navigation, video priority and sign-out", flush=True)
        for book in admin.call("/books"):
            if book["format"] == "txt":
                admin.call("/books/" + book["id"] + "/shelf", "PUT", dict(on=True), 204)
        before = {b["id"]: (b["onShelf"], b["page"]) for b in admin.call("/books")}
        with browser_session(guest.base, root, login["password"]) as run:
            assert "shelfPreviewOK" in run(Path(__file__).with_name("home_shelf_browser.cjs")).split("### Ran Playwright code")[0]
        assert before == {b["id"]: (b["onShelf"], b["page"]) for b in admin.call("/books")}
        assert not any(b["onShelf"] for b in member.call("/books"))
        print("PASS personal shelf, responsive covers, search, compact layout and management", flush=True)
        (root / "videos/山河纪行.webm").rename(root / "held.webm")
        scan_video(admin)
        assert not admin.call("/home")["videos"]
        assert not admin.call("/home/arrivals")["videos"]
        assert not admin.call("/watch-history")["items"][0]["available"]
        position(scoped, "/listen", 2, 45000, 45000)
        assert all(a["music"] for a in admin.call("/home")["audio"])
        print("PASS missing video kept in history, completed audiobook hidden", flush=True)
        with browser_session(guest.base, root, second["password"]) as run:
            assert "memberHome" in run(Path(__file__).with_name("home_member_browser.cjs"))
        assert detail(admin)["tracks"] == queue["tracks"]
        print("PASS separate member, arrival retry, album and audiobook playback")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(parser.parse_args(), Path(temp))
