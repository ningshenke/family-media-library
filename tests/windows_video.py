"""Exercise only the installed-format Windows host and generated films."""
import argparse
import hashlib
from pathlib import Path
import secrets
import subprocess
import tempfile

from browser_session import browser_session
from notebook import Client, HTTP
from originals import scan_video
from video_transcoding import fixtures, check_stream
from windows_comic_upgrade import windows_host


def exercise(root, args):
    ffmpeg = args.ffmpeg
    films = root / "videos"
    fixtures(ffmpeg, films)
    text = root / "台词.srt"
    text.write_text("1\n00:00:00,100 --> 00:00:07,900\n风吹过海面。\n", encoding="utf8")
    subprocess.run([ffmpeg, "-v", "error", "-i", films/"兼容影片.mkv", "-i", text,
                    "-map", "0", "-map", "1", "-c", "copy", "-c:a:0", "ac3",
                    "-disposition:a:0", "default", "-disposition:a:1", "0",
                    "-metadata:s:a:0", "language=chi", "-metadata:s:a:1", "language=eng",
                    "-metadata:s:a:0", "title=国语配音", films/"双语.mkv"], check=True, timeout=40)

    def hashes():
        return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in films.iterdir()
                if p.is_file()}

    originals = hashes()
    movie = "/videos/" + originals["双语.mkv"]
    # Exact size ceiling, invalid input and a fresh successful retry.
    for source, limit, result in [("转封装.mkv", 512, 6), ("原片.mp4", 1000000, 2),
                                  ("转封装.mkv", 1000000, 0)]:
        dest = root / "stage.mp4"
        with (films/source).open("rb") as src, dest.open("wb") as out:
            r = subprocess.run([args.host/"reader-video-remux.exe", str(limit), "remux", "matroska", "1"],
                               stdin=src, stdout=out, timeout=20)
            assert r.returncode == result, (source, limit, r.returncode)
        assert dest.stat().st_size <= limit

    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        scan_video(admin)
        admin.call(movie+"/progress", "PUT", dict(positionMs=2100, durationMs=8000, revision=0))
        guest.call(movie+"/play?compatible=true", "POST", status=401)
        out = root / "copy.mp4"

        def start(name, query=""):
            return admin.call("/videos/"+originals[name]+"/play"+query, "POST")

        direct = start("原片.mp4")
        assert direct["mode"] == "direct"
        with HTTP.open(guest.base+direct["src"]) as stream:
            assert stream.read() == (films/"原片.mp4").read_bytes()
        for title, query, mode, codec, hz in [
            ("转封装.mkv", "", "remux", "h264", 440),
            ("高清影片.mkv", "?copy=hevc", "remux", "hevc", 440),
            ("高清影片.mkv", "", "video-transcode", "h264", 440),
            ("旧编码.mp4", "?compatible=true", "video-transcode", "h264", None),
            ("网络封装.webm", "?compatible=true", "video-transcode", "h264", None),
            ("双语.mkv", "", "video-transcode", "h264", 330),
        ]:
            grant = start(title, query)
            assert grant["mode"] == mode, (title, grant["mode"])
            check_stream(admin, grant, ffmpeg, out, codec, hz)
            print("PASS", title, mode, codec, hz, flush=True)
        tracks = grant["audio"]["tracks"]
        assert len(tracks) == 2 and tracks[0]["transcode"] and grant["progress"]["positionMs"] == 2100
        selected = tracks[1]["index"]
        changed = admin.call(movie+"/audio-choice?compatible=true", "PUT", dict(revision=0, track=selected))
        assert changed["progress"]["positionMs"] == 2100
        check_stream(admin, changed, ffmpeg, out, "h264", 660)
        catalog = admin.call(movie+"/subtitles?picture=true&styled=true")
        assert not catalog["styledAvailable"] and len(catalog["tracks"]) == 1, catalog
        if args.browser:
            with browser_session(guest.base, root, login["password"]) as run:
                assert "decoded" in run(Path(__file__).with_name("windows_video_browser.cjs")).split("### Ran Playwright code")[0]
            selected = tracks[0]["index"]
    with windows_host(root, args.host) as (guest, _):
        admin.base = guest.base
        again = admin.call(movie+"/play", "POST")
        assert again["audio"]["selected"] == selected
        assert abs(again["progress"]["positionMs"] - (5200 if args.browser else 2100)) <= 350
        check_stream(admin, again, ffmpeg, root/"again.mp4", "h264", 330 if args.browser else 660)
    assert originals == hashes()
    print("PASS output limit, retry, original hashes, audio choice and position after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--browser", action="store_true")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
