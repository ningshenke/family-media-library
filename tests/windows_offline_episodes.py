"""Exercise downloaded episodes in the installed Windows payload using an isolated media library."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_media_sets import library


def exercise(root, args):
    library(root, args.ffmpeg)
    folder = root / "videos/群山来信"
    (folder / "群山来信.S02E02.特别版.webm").write_bytes((folder / "群山来信.S02E02.webm").read_bytes() + b"cut")
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        scan_video(admin)
        items = admin.call("/offline/media?kind=video")["items"]
        assert len(items) == 7
        first = next(m["id"] for m in items if m["series"]["season"] == 1 and m["series"]["episode"] == 1
                     and sum(r["series"]["id"] == m["series"]["id"] for r in items) == 6)
        admin.call("/videos/" + first + "/progress", "PUT",
                   dict(positionMs=7000, durationMs=48000, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            assert "offlineEpisodesOK" in run(Path(__file__).with_name("offline_episodes_browser.cjs"))
        items = admin.call("/offline/media?kind=video")["items"]
        assert next(m for m in items if m["id"] == first)["progress"]["positionMs"] == 9000
        assert next(m for m in items if m["series"]["season"] == 2 and m["series"]["episode"] == 1
                    )["progress"]["positionMs"] == 14000
        print("PASS offline variants, exact cross-season search, fullscreen switch, time, subtitles and conflict")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
