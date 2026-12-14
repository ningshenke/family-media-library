"""Check that a Windows download restores exactly one of two text tracks."""
import argparse
from pathlib import Path
import secrets
import shutil
import tempfile

from browser_session import browser_session
from notebook import Client
from originals import scan_video
from timed_text_movies import movies
from windows_comic_upgrade import windows_host


def exercise(root, args):
    movie = next(movies(root, args.ffmpeg))
    (root / "videos").mkdir()
    shutil.copyfile(movie, root / "videos" / movie.name)
    login = dict(name="家人", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        scan_video(admin)
        prefix = "/videos/" + admin.call("/videos")[0]["id"]
        subs = admin.call(prefix + "/subtitles?picture=true&styled=true")
        track = next(t["id"] for t in subs["tracks"] if "English" in t["label"])
        admin.call(prefix + "/subtitle-choice", "PUT", dict(track=track, revision=subs["revision"]))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("download_tracks_browser.cjs"))
            assert "tracksOK" in result.split("### Ran Playwright code")[0]
        print("PASS saved English, changed to Chinese, offline reload, exclusive track selection and off")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
