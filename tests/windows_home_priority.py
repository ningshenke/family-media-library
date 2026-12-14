"""Preserve old progress. Distinguish four saves in a single wall-clock second."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import shutil
import sqlite3
import tempfile
import time

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home import prepare, seed, position
from rollback_to_0_165 import rollback


HOME = "/home?extended=true&works=true"


def content(data):
    return [(item["id"], item["positionMs"], item["durationMs"], item["updatedAt"])
            for item in data["videoWorks"] + data["audio"]]


def check_time(row):
    assert row["updatedAtMs"] // 1000 == row["updatedAt"]
    return row["updatedAtMs"]


def exercise(root, args):
    film = prepare(root, args.ffmpeg, illustrated=True)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, args.old_host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        seed(admin, film)
        initial = admin.call(HOME)
        assert all("updatedAtMs" not in row for row in initial["videoWorks"] + initial["audio"])
    db = root / "data" / "reader.sqlite3"
    with closing(sqlite3.connect(db)) as con:
        assert con.execute("PRAGMA user_version").fetchone() == (63,)

    with windows_host(root, args.host) as (guest, _):
        admin.base = guest.base
        upgraded = admin.call(HOME)
        assert content(upgraded) == content(initial)
        assert all(check_time(row) == row["updatedAt"] * 1000
                   for row in upgraded["videoWorks"] + upgraded["audio"])
        peer = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        album = next(row["id"] for row in upgraded["audio"] if not row["music"])
        audio = Client(guest.base, admin.call("/audiobooks/" + album + "/play", "POST")["control"])
        queue = Client(guest.base, admin.call("/music/queue/play", "POST", {})["control"])
        series, = peer.call("/comic-series")
        issue = series["chapters"][3]["book"]
        for turn in range(3):
            # Place saves near the beginning of a second. Slow hosts may
            # cross into the next second, so check actual server stamps.
            time.sleep(1.04 - time.time() % 1)
            peer.call("/books/" + issue + "/progress", "PUT", dict(page=1, offset=0, revision=turn))
            time.sleep(.025)
            peer.call("/videos/" + film + "/progress", "PUT",
                      dict(positionMs=8000 + turn, durationMs=24000, revision=1 + turn))
            time.sleep(.025)
            position(queue, "/music/player", 0, 12000 + turn, 42000)
            time.sleep(.025)
            position(audio, "/listen", 1, 15000 + turn, 44000)
            saved = admin.call(HOME)
            movie, = saved["videoWorks"]
            track, chapter = saved["audio"]
            assert track["queue"] and not chapter["music"]
            times = [saved["lastReadAt"], check_time(movie), check_time(track), check_time(chapter)]
            if times[0] // 1000 == times[-1] // 1000:
                break
        assert times == sorted(set(times)) and times[0] // 1000 == times[-1] // 1000
        with browser_session(guest.base, root, login["password"]) as run:
            proof = run(Path(__file__).with_name("home_priority.cjs"))
            assert "priorityOK" in proof.split("### Ran Playwright code")[0]
        assert admin.call(HOME) == saved
        print("PASS 63 upgrade, unchanged old positions, same-second book, video, queue and narration", flush=True)
    older = root / "older"
    copy = rollback(db, older / "data")
    for folder in ("books", "videos", "music", "audiobooks"):
        shutil.copytree(root / folder, older / folder)
    with windows_host(older, args.old_host) as (guest, _):
        admin.base = guest.base
        assert content(admin.call(HOME)) == content(saved)
        admin.call("/videos/" + film + "/progress", "PUT",
                   dict(positionMs=14000, durationMs=24000, revision=2 + turn))
    with windows_host(older, args.host) as (guest, _):
        admin.base = guest.base
        newest = admin.call(HOME)
        assert newest["audio"] == saved["audio"]
        assert newest["videoWorks"][0]["positionMs"] == 14000
        assert check_time(newest["videoWorks"][0]) > times[-1]
    for path in (db, copy):
        with closing(sqlite3.connect(path)) as con:
            assert con.execute("PRAGMA user_version").fetchone() == (64,)
            assert con.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
            assert not con.execute("PRAGMA foreign_key_check").fetchone()
    print("PASS 0.165 rollback boot, new save, re-upgrade, intact originals and timestamp order")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("host", "old-host", "ffmpeg"):
        parser.add_argument("--"+name, required=True, type=Path)
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
