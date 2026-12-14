"""Test the first visit, multi-file transfer recovery and poster choices on an isolated host."""
import argparse
from io import BytesIO
from pathlib import Path
import secrets
import subprocess
import tempfile

from PIL import Image
from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_video_posters import picture


def generate(ffmpeg, target, segments, large=False):
    command = [ffmpeg, "-v", "error"]
    for source, seconds in segments:
        command += ["-f", "lavfi", "-i", source + (":" if "=" in source else "=") + f"s=640x360:r=12:d={seconds}"]
    n = len(segments)
    if n > 1:
        command += ["-filter_complex", "".join(f"[{i}:v]" for i in range(n)) + f"concat=n={n}:v=1:a=0"]
    command += ["-c:v", "libx264", "-threads", "2", "-g", "12", "-pix_fmt", "yuv420p"]
    if large:
        command += ["-b:v", "6M", "-minrate", "6M", "-maxrate", "6M",
                    "-bufsize", "6M", "-x264-params", "nal-hrd=cbr"]
    subprocess.run(command + [target], check=True, timeout=30)


def exercise(root, args):
    folder = root / "videos" / "旅途"
    folder.mkdir(parents=True)
    opening, bright, blank = "清晨", "远山", "留白"
    first = root / (opening + ".mp4")
    generate(args.ffmpeg, first, [("color=c=black", 4), ("testsrc2", 6)], True)
    assert 4 * 1024**2 < first.stat().st_size < 8 * 1024**2
    generate(args.ffmpeg, root / (bright + ".mp4"), [("color=c=white", 6), ("testsrc2", 4)])
    generate(args.ffmpeg, root / (blank + ".mp4"), [("color=c=black", 4)])
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("video_transfer_browser.cjs"))
            assert "transferOK" in result.split("### Ran Playwright code")[0]
        assert not client.call("/video-uploads")
        videos = {v["title"]: v["id"] for v in client.call("/videos")}
        assert set(videos) == {opening, bright, blank}
        assert all((folder / p.name).read_bytes() == p.read_bytes() for p in root.glob("*.mp4"))
        print("PASS interrupted transfer, resumed byte offset, retry, target folder, exact originals")
        for title, offset, black in [(opening, 50, True), (bright, 75, False)]:
            ident = videos[title]
            auto = picture(client, ident, "frame")[0]
            assert auto == picture(client, ident, "frame", offset)[0]
            sample = picture(client, ident, "frame", 20)[0]
            with Image.open(BytesIO(sample)) as frame:
                lo, hi = frame.convert("L").getextrema()
                assert (hi < 10 if black else lo > 245)
            assert auto != sample
            assert auto == picture(client, ident, "frame")[0]
        client.call("/videos/" + videos[blank] + "/poster", status=204)
        picture(client, videos[blank], "frame", 20)
        print("PASS black opening, white opening, blank fallback, cached and explicit captures")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("host", "ffmpeg"):
        parser.add_argument("--" + name, required=True, type=Path)
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
