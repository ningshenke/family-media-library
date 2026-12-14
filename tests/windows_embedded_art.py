"""Embedded artwork in the packaged server, library, stream and offline player."""
import argparse
import base64
from io import BytesIO
from pathlib import Path
import secrets
import struct
import subprocess
import tempfile
from urllib.request import Request

from PIL import Image, ImageDraw, PngImagePlugin

from browser_session import browser_session
from music_lists import edit
from notebook import HTTP, Client
from windows_comic_upgrade import windows_host
from windows_home import position
from windows_player_art import decoded


def artwork(index):
    img = Image.new("RGB", (570, 570), ["#194777", "#d45125", "#167062"][index % 3])
    pen = ImageDraw.Draw(img)
    pen.ellipse((100+index*15, 80, 354+index*15, 334), "#ffce7a")
    for i in range(5):
        y = 242 + i * 51
        pen.polygon([(0, y), (160, y+35), (355, y-19), (510, y+23), (570, y), (570, 570), (0, 570)],
                    ["#79b6bc", "#4a979b", "#317180", "#224b68", "#183451"][i])
    note = PngImagePlugin.PngInfo()
    note.add_text("Comment", "fixture private metadata")
    data = BytesIO()
    img.save(data, "PNG", pnginfo=note)
    return data.getvalue()


def encode(ffmpeg, output, n, cover=None, *, kind="Cover (front)", seconds=25):
    output.parent.mkdir(exist_ok=True, parents=True)
    ext = output.suffix.lower()
    args = [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"sine=frequency={215+n*45}:duration={seconds}"]
    audio = {".flac": "flac", ".mp3": "libmp3lame", ".m4a": "aac", ".m4b": "aac",
             ".ogg": "libvorbis", ".opus": "libopus"}[ext]
    if cover and ext in (".ogg", ".opus"):
        block = struct.pack(">II", 3, 9) + b"image/png" + struct.pack(">IIIIII", 0, 570, 570, 24, 0, len(cover)) + cover
        args += ["-metadata", "METADATA_BLOCK_PICTURE="+base64.b64encode(block).decode()]
    elif cover:
        args += ["-f", "image2pipe", "-c:v", "png", "-i", "pipe:0", "-map", "0:a", "-map", "1:v",
                 "-c:v", "copy", "-disposition:v", "attached_pic", "-metadata:s:v", "comment="+kind]
    if ext in (".m4a", ".m4b"):
        args += ["-f", "ipod"]
    subprocess.run([*args, "-c:a", audio, output], input=cover or b"", check=True, timeout=30)


def inspect_covers(root, ffmpeg, host):
    # ID3v2.3 APIC allows front, back and unclassified pictures in one tag.
    audio = root / "frame.mp3"
    encode(ffmpeg, audio, 12, seconds=1)
    raw = audio.read_bytes()
    if raw.startswith(b"ID3"):
        raw = raw[10+sum(v << (7*(3-n)) for n, v in enumerate(raw[6:10])):]

    def apic(kind, data):
        body = b"\0image/png\0"+bytes([kind, 0])+data
        return b"APIC"+struct.pack(">I", len(body))+bytes(2)+body

    def inspect(tag):
        size = bytes((len(tag) >> n) & 127 for n in (21, 14, 7, 0))
        with audio.open("wb") as out:
            out.write(b"ID3\3\0\0"+size+tag+raw)
        with audio.open("rb") as source:
            return subprocess.run([host/"reader-music-inspect.exe", "--cover"], stdin=source,
                                  capture_output=True, timeout=8, check=True).stdout

    assert inspect(apic(0, artwork(0))+apic(3, artwork(1))) == artwork(1)
    assert inspect(apic(4, artwork(1))+apic(0, artwork(2))) == artwork(2)
    assert not inspect(apic(3, artwork(1)+bytes(8*1024*1024)))


def prepare(root, ffmpeg):
    album = root / "music" / "Radio"
    for i, name in enumerate(["01 Dawn.mp3", "02 Twilight.mp3", "03 Night.mp3"]):
        encode(ffmpeg, album / name, i, None if i == 2 else artwork(i), seconds=72)
    encode(ffmpeg, root / "audiobooks/夜航/序章.m4b", 3, artwork(2))
    return album


def scan(guest, code, login):
    user = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    for kind in ("music", "audiobooks"):
        response = user.call("/"+kind+"/scan", "POST", timeout=45)
        assert response["failed"] == 0, response
    albums = {a["title"]: a["id"] for a in user.call("/music/albums")["albums"]}
    songs = {t["title"]: t["id"] for a in albums.values() for t in user.call("/music/albums/"+a)["tracks"]}
    return user, albums, songs


def tone(data):
    assert b"fixture private metadata" not in data
    with Image.open(BytesIO(data)) as im:
        assert max(im.size) <= 720 and not im.getexif()
        rgb = im.convert("RGB").getpixel((12, 12))
        return [1, 2, 0][rgb.index(max(rgb))]


def exercise(root, args):
    inspect_covers(root, args.ffmpeg, args.host)
    album = prepare(root, args.ffmpeg)
    formats = ["flac", "m4a", "ogg", "opus"]
    for i, ext in enumerate(formats):
        encode(args.ffmpeg, root / ("music/常用格式/样本"+str(i)+"."+ext), 4+i, artwork(i))
    encode(args.ffmpeg, root / "music/封底/背面.mp3", 8, artwork(1), kind="Cover (back)")
    encode(args.ffmpeg, root / "music/手工/单曲.mp3", 9, artwork(0))
    (root / "music/手工/cover.png").write_bytes(artwork(1))
    (root / "music/手工/单曲.cover.png").write_bytes(artwork(2))
    damaged = root / "music/封底/损坏图片.mp3"
    encode(args.ffmpeg, damaged, 10, artwork(0))
    packet = damaged.read_bytes()
    assert artwork(0) in packet
    damaged.write_bytes(packet.replace(artwork(0), bytes(len(artwork(0)))))
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        user, albums, songs = scan(guest, code, login)

        def thumb(endpoint):
            req = Request(user.base+"/api/v1/"+endpoint, headers={"Authorization":"Bearer "+user.token})
            with HTTP.open(req, timeout=8) as response:
                assert response.headers["Cache-Control"] == "private, no-store"
                return tone(response.read()) if response.status == 200 else None

        def cover(track):
            return thumb("audio-tracks/"+track+"/cover")

        def saved(track):
            return user.call("/offline/media/audio/"+track+"/art")

        first, second, last = [songs[s] for s in ("01 Dawn", "02 Twilight", "03 Night")]
        guest.call("/audio-tracks/"+first+"/cover", status=401)
        assert thumb("audio-covers/"+albums["Radio"]) == 0
        assert [cover(t) for t in (first, second, last)] == [0, 1, None]
        assert not saved(last)["art"] and cover(songs["背面"]) is None
        assert cover(songs["损坏图片"]) is None and not saved(songs["损坏图片"])["art"]
        assert cover(songs["单曲"]) == 2
        (root / "music/手工/单曲.cover.png").write_bytes(b"broken")
        assert cover(songs["单曲"]) == 1
        for i, ext in enumerate(formats):
            ident = songs["样本"+str(i)]
            assert cover(ident) == i % 3 and tone(decoded(saved(ident))) == i % 3, ext
        book, = user.call("/audiobooks")["books"]
        chapter = user.call("/audiobooks/"+book["id"]+"/chapters")["chapters"][0]["id"]
        assert thumb("audio-covers/"+book["id"]) == 2 and tone(decoded(saved(chapter))) == 2
        edit(user, "queue", "add", track=second)
        ticket = user.call("/music/queue/play", "POST", {})
        stream = "/play/audio/"+ticket["stream"]+"/"
        guest.call(stream+first+"/art", status=401)
        assert tone(decoded(guest.call(stream+second+"/art"))) == 1
        print("PASS MP3 FLAC M4A M4B Vorbis Opus, manual priority, no back cover, bounded private JPEG and grant scope", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            assert "embeddedOK" in run(Path(__file__).with_name("embedded_art_browser.cjs"))
        ticket = user.call("/music/albums/"+albums["Radio"]+"/play", "POST", dict(track=first))
        position(Client(guest.base, ticket["control"]), "/listen", 0, 7000, 72000)
        before = saved(first)
        replacement = root / "replacement.mp3"
        encode(args.ffmpeg, replacement, 0, artwork(2), seconds=72)
        replacement.replace(album/"01 Dawn.mp3")
        assert cover(first) is None
        user.call("/offline/media/audio/"+first+"/art", status=409)
        assert not user.call("/music/scan", "POST")["failed"]
        after = saved(first)
        assert before["etag"] != after["etag"] and tone(decoded(after)) == 2
        assert thumb("audio-covers/"+albums["Radio"]) == 2
        updated = user.call("/music/albums/"+albums["Radio"])["listen"]
        assert updated["lastId"] == first and updated["positionMs"] == 7000
        print("PASS exact search, mini switch, offline, artwork changed on rescan with progress and track ID preserved")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
