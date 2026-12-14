"""Browse a generated music library and audiobook collection on a packaged host."""
import argparse
from io import BytesIO
from pathlib import Path
import secrets
import tempfile
from urllib.request import Request

from PIL import Image

from audio_uploads import sample
from browser_session import browser_session
from music_lists import detail, edit
from notebook import Client, HTTP
from windows_comic_upgrade import windows_host
from windows_home import position
from windows_offline_strip import landscape


def add_lyrics(root):
    lines = ["[00:00.10]沿着海岸，看星光落在海面上", "[00:15.00]潮声又起",
             "[00:17.00]晚风吹过防波堤", "[00:19.00]街灯次第亮起",
             "[00:21.00]听，远处的汽笛", "[00:23.00]小船轻轻摇",
             "[00:25.00]落日的余晖", "[00:27.00]染红天边的云",
             "[00:29.00]白帆映着霞光", "[00:31.00]归舟过江",
             "[00:33.00]灯火倒映在水面", "[00:35.00]等着你回家",
             "[00:37.00]月光落在窗前", "[00:39.00]悄悄说晚安"]
    (root / "music/港湾/潮声.lrc").write_text("\n".join(lines), encoding="utf8")


def prepare(root):
    titles = ["港湾", "清晨", "雪线", "夏日来信", "星空", "雨巷", "夜班列车"]
    for n, album in enumerate(titles):
        folder = root / "music" / album
        folder.mkdir(parents=True)
        songs = [["潮声", "晚风", "纸船"], ["林间", "山雀"]][n] if n < 2 else [album+"序曲"]
        for i, song in enumerate(songs):
            (folder / (song+".wav")).write_bytes(sample(46+n*4+i))
    (root / "music/港湾/cover.png").write_bytes(landscape(1))
    (root / "music/清晨/林间.cover.png").write_bytes(landscape(2))
    (root / "music/雪线/cover.png").write_bytes(b"not an image")
    Image.new("RGB", (100, 100), "red").save(root / "music/cover.png")
    for n, (title, count) in enumerate([("山居笔记", 55), ("古城记", 3), ("天边的云", 2), ("风从海上来", 6)]):
        folder = root / "audiobooks" / title
        folder.mkdir(parents=True)
        if n < 2:
            (folder / "cover.png").write_bytes(landscape(3+n))
        for i in range(count):
            suffix = " 归途" if i == count-1 else ""
            (folder / f"第{i+1:03}章{suffix}.wav").write_bytes(sample(32+i+2*n))


def seed(guest, code, login):
    admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    for kind in ("music", "audiobooks"):
        result = admin.call("/"+kind+"/scan", "POST", timeout=50)
        assert not result["failed"], result
    books = {b["title"]: b["id"] for b in admin.call("/audiobooks")["books"]}
    albums = {a["title"]: a["id"] for a in admin.call("/music/albums")["albums"]}
    songs = {t["title"]: t["id"] for album in albums.values()
             for t in admin.call("/music/albums/"+album)["tracks"]}
    for title, i, pos, duration in [("古城记", 2, 36000, 36000), ("天边的云", 0, 36000, 36000),
                                    ("山居笔记", 2, 9000, 34000)]:
        grant = admin.call("/audiobooks/"+books[title]+"/play", "POST")
        position(Client(guest.base, grant["control"]), "/listen", i, pos, duration)
    for name in ("潮声", "林间"):
        edit(admin, "queue", "add", track=songs[name])
    edit(admin, "favorites", "add", track=songs["林间"])
    grant = admin.call("/music/queue/play", "POST", {})
    position(Client(guest.base, grant["control"]), "/music/player", 0, 8000, 46000)
    return admin, books, albums, songs


def verify_resume(client, member, guest, albums, songs, root):
    work = albums["港湾"]
    path = "/audio-works/"+work+"/resume"
    guest.call(path, status=401)
    client.call("/audio-works/unknown/resume", status=404)
    assert member.call(path)["lastId"] is None
    after = client.call(path)
    assert after["lastId"] == songs["纸船"]
    plan = client.call("/music/albums/"+work)
    assert plan["listen"] == after
    tracks = plan["tracks"]
    grant = client.call("/music/queue/play", "POST", {"album": work})
    player = Client(client.base, grant["control"])

    def album():
        return next(a for a in client.call("/music/albums")["albums"] if a["id"] == work)

    position(player, "/music/player", 0, 46000, 46000)
    assert album()["playNext"] == tracks[1]["title"] and not album()["finished"]
    assert client.call(path)["nextId"] == tracks[1]["id"]
    position(player, "/music/player", len(tracks)-1, 46000, 46000)
    assert album()["finished"] and album()["playNext"] is None
    last = root/"music"/"港湾"/(tracks[-1]["title"]+".wav")
    last.rename(last.with_suffix(".hold"))
    client.call("/music/scan", "POST")
    assert album()["missing"] and not album()["finished"] and client.call(path)["missing"]
    assert not any(a["lastId"] or a["finished"] or a["missing"] for a in member.call("/music/albums")["albums"])


def cover(client, item):
    req = Request(client.base+"/api/v1/audio-covers/"+item, headers={"Authorization":"Bearer "+client.token})
    with HTTP.open(req, timeout=8) as reply:
        assert reply.headers["Cache-Control"] == "private, no-store" and reply.status == 200
        image = Image.open(BytesIO(reply.read()))
        assert 0 < image.width <= 480 and 0 < image.height <= 720
        assert not image.getexif()
        return image.convert("RGB").getpixel((10, 10))


def exercise(root, host):
    prepare(root)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client, books, albums, songs = seed(guest, code, login)
        other = dict(name="家人", password=secrets.token_hex(14))
        client.call("/users","POST",other)
        member = Client(guest.base,guest.call("/auth/login","POST",other)["token"])
        route = "/audiobooks/"+books["山居笔记"]+"/chapters"
        guest.call(route, status=401)
        guest.call("/audio-covers/"+albums["港湾"], status=401)
        client.call("/audiobooks/"+albums["清晨"]+"/chapters", status=404)
        assert len(member.call(route)["chapters"]) == 55
        assert all(set(t)=={"id","title"} for t in client.call(route)["chapters"])
        assert all(b["lastId"] is None and not b["finished"] for b in member.call("/audiobooks")["books"])
        assert cover(client, albums["港湾"]) != cover(member, albums["清晨"])
        cover(client, books["山居笔记"])
        client.call("/audio-covers/"+albums["雪线"],status=204)
        client.call("/audio-covers/"+albums["星空"],status=204)
        assert [b["title"] for b in client.call("/audiobooks?q=055")["books"]] == ["山居笔记"]
        with browser_session(guest.base,root,login["password"]) as run:
            assert "soundReady" in run(Path(__file__).with_name("sound_browser.cjs"))
        assert [t["id"] for t in detail(client)["tracks"]] == [songs[t] for t in ("潮声","纸船","林间")]
        assert detail(member)["tracks"] == []
        assert len(client.call("/music/lists")["favorites"]) == 2
        assert member.call("/music/lists")["favorites"] == []
        assert all(b["lastId"] is None for b in member.call("/audiobooks")["books"])
        verify_resume(client, member, guest, albums, songs, root)
        print("PASS album progress, next, finished, missing file and per-member resume")
        (root/"audiobooks/山居笔记/第001章.wav").write_bytes(b"changed")
        (root/"audiobooks/山居笔记/第002章.wav").write_bytes(b"changed")
        (root/"audiobooks/山居笔记/第003章.wav").write_bytes(b"changed")
        (root/"audiobooks/山居笔记/第004章.wav").write_bytes(b"changed")
        client.call("/audio-covers/"+books["山居笔记"],status=204)
    with windows_host(root,host) as (guest,_):
        client = Client(guest.base,guest.call("/auth/login","POST",login)["token"])
        position_data = {b["title"]:b for b in client.call("/audiobooks")["books"]}
        assert position_data["天边的云"]["lastChapter"] == "第001章"
        last = position_data["山居笔记"]
        assert last["lastChapter"] == "第055章 归途" and last["positionMs"] >= 11000, last
        grant = client.call("/audiobooks/"+books["山居笔记"]+"/play","POST")
        resumed = Client(guest.base,grant["control"]).call("/listen")["playFrom"]
        assert resumed["chapter"]==last["lastId"] and resumed["positionMs"]==last["positionMs"]
    print("PASS protected covers, search, playlists, next without restart, chapter selection, isolation and persisted position")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
