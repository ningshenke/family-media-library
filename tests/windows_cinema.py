"""Exercise the packaged Windows video player with synthetic VP8 and Chinese subtitles."""
import argparse
import io
import math
from pathlib import Path
import secrets
import subprocess
import tempfile

from PIL import Image, ImageDraw

from browser_session import browser_session
from notebook import Client
from originals import scan_video
from windows_comic_upgrade import windows_host


def prepare(root, ffmpeg, *, transcode=False):
    folder = root / "videos" / "群山来信"
    folder.mkdir(parents=True, exist_ok=True)
    for i, episode in enumerate(["S01E01", "S01E02", "S02E01", "S02E02"]):
        suffix, codec = ("mkv", "mpeg4") if transcode else ("webm", "libvpx")
        path = folder / f"群山来信.{episode}.{suffix}"
        frames = io.BytesIO()
        for t in range(48):
            frame = Image.new("RGB", (640, 360), (220, 192, 152))
            draw = ImageDraw.Draw(frame)
            for y in range(360):
                draw.line((0, y, 640, y), fill=(50 + y//2, 70 + 2*i + y//3, 100 + y//5))
            x = 422 - i*45
            draw.ellipse((x, 60+t, x+75, 135+t), fill=(255, 227, 172))
            for j in range(4):
                pts = [(x, 156 + j*45 + int(31*math.sin(x/80+j+2*i+t*.009)+12*math.sin(x/37+j)))
                       for x in range(0, 641, 4)]
                draw.polygon(pts+[(640, 360), (0, 360)], (68-17*j, 120-22*j, 135-23*j))
            frame.save(frames, "JPEG")
        subprocess.run([ffmpeg, "-v", "error", "-f", "image2pipe", "-framerate", "1",
                        "-c:v", "mjpeg", "-i", "pipe:0", "-c:v", codec, "-threads", "3", str(path)],
                       input=frames.getvalue(), check=True, timeout=40)
        path.with_suffix(".zh.srt").write_text("1\n00:00:00,500 --> 00:00:41,000\n山那边就是海。\n", encoding="utf8")


def seed(guest, code, login):
    admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    scan_video(admin)
    episodes = sorted(admin.call("/videos"), key=lambda v: (v["series"]["season"], v["series"]["episode"]))
    assert len(episodes) == 4 and len({v["series"]["id"] for v in episodes}) == 1
    item, = admin.call("/home/arrivals")["videos"]
    assert item["series"] == episodes[0]["series"]["id"] and item["count"] == 4
    paths = ["/videos/" + v["id"] for v in episodes]
    admin.call(paths[0]+"/progress", "PUT", dict(positionMs=7000, durationMs=48000, revision=0))
    return admin, paths


def exercise(directory, args):
    prepare(directory, args.ffmpeg)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(directory, args.host, setup=True) as (guest, code):
        admin, paths = seed(guest, code, login)
        with browser_session(guest.base, directory, login["password"]) as run:
            assert "offlineCues" in run(Path(__file__).with_name("cinema_browser.cjs")).split("### Ran Playwright code")[0]
        expected = [(14700, 15500), (47900, 48000), (10000, 13000)]
        videos = {v["id"]: v["progress"] for v in admin.call("/videos")}
        for path, (low, high) in zip(paths, expected):
            ms = videos[path.split("/")[-1]]["positionMs"]
            assert low <= ms <= high, ms
        assert videos[paths[-1].split("/")[-1]]["revision"] == 0
        print("PASS gestures, cross-season autoplay, separate progress, failed switch recovery and offline subtitles")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
