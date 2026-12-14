"""Home continuation across media kinds, episodes, devices and accounts."""
import argparse
from pathlib import Path
import secrets
import tempfile
import time

from browser_session import browser_session
from notebook import Client
from windows_cinema import prepare as episodes
from windows_comic_upgrade import windows_host
from windows_home import prepare, seed


def exercise(root, args):
    film = prepare(root, args.ffmpeg, illustrated=True)
    episodes(root, args.ffmpeg)
    login = dict(name="馆员", password=secrets.token_urlsafe(20))
    second = dict(name="家人", password=secrets.token_urlsafe(20))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        seed(admin, film)
        guest.call("/home?extended=true", status=401)
        admin.call("/users", "POST", second)
        member = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])
        other = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        items = sorted([v for v in admin.call("/videos") if v.get("series")],
                       key=lambda v: (v["series"]["season"], v["series"]["episode"]))
        assert len(items) == 4
        time.sleep(.025)  # A distinct clock tick from the previous queue save.
        for i, video in enumerate(items):
            admin.call("/videos/"+video["id"]+"/progress", "PUT",
                       dict(positionMs=5000+i*1000, durationMs=48000, revision=0))
        initial = admin.call("/home?extended=true")
        assert [v["id"] for v in initial["videos"]] == [v["id"] for v in reversed(items)] + [film]
        assert len(admin.call("/home")["videos"]) == 4
        empty = dict(videos=[], audio=[], lastReadAt=0)
        assert member.call("/home?extended=true") == empty
        with browser_session(guest.base, root, login["password"]) as run:
            assert "activityOpened" in run(Path(__file__).with_name("resume_desk.cjs")).split("### Ran Playwright code")[0]
            series, = other.call("/comic-series")
            book = series["chapters"][4]["book"]
            other.call("/books/"+book+"/progress", "PUT", dict(page=1, offset=0, revision=0))
            changed = admin.call("/home?extended=true")
            assert changed["lastReadAt"] > initial["lastReadAt"]
            assert "deviceResumed" in run(Path(__file__).with_name("resume_foreground.cjs")).split("### Ran Playwright code")[0]
        assert member.call("/home?extended=true") == empty
        print("PASS compact and extended history, separate member, foreground reading, older issue and movie")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
