"""Use a disposable Windows Host to exercise the video gallery and poster permissions."""
import argparse
import io
from pathlib import Path
import secrets
import tempfile
from urllib.request import Request

from PIL import Image

from browser_session import browser_session
from notebook import HTTP, Client
from originals import scan_video
from windows_cinema import prepare
from windows_comic_upgrade import windows_host


def library(root, ffmpeg):
    prepare(root, ffmpeg)
    videos = root / "videos"
    poster = Image.new("RGB", (810, 1110), "#38806e")
    poster.save(videos / "群山来信/poster.png")
    episode = (videos / "群山来信/群山来信.S01E01.webm").read_bytes()
    for title in ["长夏", "秋日", "海边", "远航", "白夜", "甲片", "乙片"]:
        (videos / (title + ".webm")).write_bytes(episode + title.encode())
    (videos / "私藏").mkdir()
    (videos / "私藏/群山来信.S01E01.webm").write_bytes(episode + b"other")
    (videos / "私藏/poster.jpg").write_bytes(b"invalid")
    (videos / "cover.png").write_bytes((videos / "群山来信/poster.png").read_bytes())
    poster.save(videos / "长夏-poster.jpg", comment=b"private metadata")
    Image.new("RGB", (1960, 1080), "#123456").save(videos / "远航-poster.jpg", comment=b"private metadata")
    (videos / "白夜.poster.png").write_bytes(b"broken")
    (videos / "海边-poster.png").write_bytes(b"x" * (8 * 1024 * 1024 + 1))


def seed(admin):
    scan_video(admin)
    films = admin.call("/videos")
    shows = [v for v in films if v.get("series")]
    assert len(shows) == 5 and len({v["series"]["id"] for v in shows}) == 2
    first = next(v for v in shows if v["originalPath"].startswith("群山来信/") and "S01E01" in v["originalPath"])
    singles = {v["title"]: v["id"] for v in films if not v.get("series")}
    for identity in (singles["远航"], first["id"]):
        admin.call("/videos/" + identity + "/progress", "PUT",
                   dict(positionMs=7000, durationMs=48000, revision=0))
    return first["id"], singles


def exercise(root, args):
    library(root, args.ffmpeg)
    login = dict(name="馆员", password=secrets.token_urlsafe(16))
    member = dict(name="家人", password=secrets.token_urlsafe(16))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", member)
        reader = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        first, films = seed(admin)
        path = "/videos/" + first + "/poster"
        guest.call(path, status=401)
        guest.call(path+"?banner=true", status=401)
        reader.call(path+"?banner=true&percent=30", status=403)
        for query, width in [("", 480), ("?banner=true", 1280)]:
            req = Request(guest.base + "/api/v1/videos/" + films["远航"] + "/poster" + query,
                          headers={"Authorization": "Bearer " + reader.token})
            with HTTP.open(req) as response:
                assert response.headers["x-poster-source"] == "sidecar"
                assert "no-store" in response.headers["Cache-Control"]
                data = response.read()
                assert b"private metadata" not in data
                with Image.open(io.BytesIO(data)) as thumb:
                    assert thumb.width == width and thumb.height <= 720
        for ident in (first, films["长夏"]):
            request = Request(guest.base + "/api/v1/videos/" + ident + "/poster",
                              headers={"Authorization": "Bearer " + reader.token})
            with HTTP.open(request) as response:
                assert "no-store" in response.headers["Cache-Control"]
                data = response.read()
                assert b"private metadata" not in data
                with Image.open(io.BytesIO(data)) as thumb:
                    assert thumb.width <= 480 and thumb.height <= 720
                    assert thumb.getpixel((0, 0))[1] > 100
        for title in ["白夜", "海边", "秋日"]:
            # Bad/missing local artwork falls back to a frame, never the
            # unrelated green poster at library root.
            request = Request(guest.base + "/api/v1/videos/" + films[title] + "/poster",
                              headers={"Authorization": "Bearer " + admin.token})
            with HTTP.open(request) as response:
                assert response.headers["x-poster-source"] == "frame"
                with Image.open(io.BytesIO(response.read())) as thumb:
                    assert thumb.size == (480, 270)
        print("PASS authenticated and resized posters, invalid, oversized and root fallback", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            assert "galleryOK" in run(Path(__file__).with_name("gallery_browser.cjs")).split("### Ran Playwright code")[0]
        assert any(v.get("series", {}).get("favorite") for v in admin.call("/videos"))
        member_items = reader.call("/videos")
        assert not any(v.get("series", {}).get("favorite") for v in member_items)
        assert all(v["watchOrder"] == 0 and v["progress"]["revision"] == 0 for v in member_items)
        assert admin.call("/videos?id=" + first)[0]["progress"]["positionMs"] > 7000
        with browser_session(guest.base, root, member["password"]) as run:
            assert "memberOK" in run(Path(__file__).with_name("gallery_member.cjs")).split("### Ran Playwright code")[0]
        (root / "videos/长夏.webm").write_bytes(b"changed")
        admin.call("/videos/" + films["长夏"] + "/poster", status=204)
        print("PASS grouped series, filters, edition grouping, playback, upload and scan controls, account isolation and stale originals")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
