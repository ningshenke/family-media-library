"""Play a real track alongside a novel with changing phone viewport insets."""
import argparse
from pathlib import Path
import secrets
import tempfile

from audio_uploads import sample as tone
from browser_session import browser_session
from music_lists import edit
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_home import position
from windows_screen_pages import sample


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    login = dict(name="馆员", password=secrets.token_hex(14))
    folder = root / "music" / "河畔"
    folder.mkdir(parents=True)
    (folder / "春晓.wav").write_bytes(tone(90))
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        user, _ = sample(guest, code, login)
        user.call("/music/scan", "POST")
        album, = user.call("/music/albums")["albums"]
        track, = user.call("/music/albums/" + album["id"])["tracks"]
        edit(user, "queue", "add", track=track["id"])
        queue = user.call("/music/queue/play", "POST", {})
        position(Client(user.base, queue["control"]), "/music/player", 0, 9000, 90000)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "musicScreensOK" in result, result
    print("PASS mini player, visible controls, screen coverage, focus and playback stop")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
