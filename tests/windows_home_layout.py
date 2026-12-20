"""Check private resume layout across devices and a rollback with old readers."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import sys
import tempfile

from windows_home import Client, browser_session, prepare, seed, windows_host

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_173 import rollback

ROUTE = "/me/home-layout"
HOME = "/home?extended=true&works=true&chapters=true&layout=true"


def state(root):
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db:
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert not db.execute("PRAGMA foreign_key_check").fetchone()
        return [db.execute(f"SELECT * FROM {table}").fetchall() for table in
                ("shelf", "progress", "progress_history", "watch_history", "video_progress",
                 "audio_progress", "music_lists", "queue_positions")]


def exercise(root, args):
    film = prepare(root, args.ffmpeg.resolve(), illustrated=True)
    login = dict(name="馆员", password=secrets.token_hex(14))
    second = dict(name="家人", password=secrets.token_hex(14))
    with windows_host(root, args.old_host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", second)
        member = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])
        seed(admin, film)
        old = admin.call("/home?extended=true&works=true")
    before = state(root)
    with windows_host(root, args.host) as (guest, _):
        member.base = admin.base = guest.base
        assert admin.call("/home?extended=true&works=true") == old
        guest.call(ROUTE, status=401)
        original = admin.call(ROUTE)
        other = member.call(ROUTE)
        assert not original["revision"] and original["layout"] == other["layout"]
        comic, = admin.call("/comic-series")
        chapter = "books/" + comic["chapters"][2]["book"]
        movie = "file/" + film
        data = admin.call(HOME)
        music, = [entry for entry in data["audio"] if entry["music"]]
        audio, = [entry for entry in data["audio"] if not entry["music"]]
        settings = dict(order=["music", "headset", "videos", "books"],
                        pinned=[chapter, "headset/" + audio["id"]],
                        hidden=[movie, "music/" + music["id"]])
        member.call(ROUTE, "PUT", dict(other, layout=settings), 400)
        member.call(ROUTE, "PUT", dict(original, layout=settings), 409)
        for invalid in (dict(settings, pinned=[movie]), dict(settings, order=["books"] * 4),
                        dict(settings, hidden=["books/unknown"]), dict(settings, hidden=["file/"])):
            admin.call(ROUTE, "PUT", dict(original, layout=invalid), 400)
        current = admin.call(ROUTE, "PUT", dict(original, layout=settings))
        assert current == admin.call(ROUTE, "PUT", dict(original, layout=settings))
        assert admin.call(HOME)["layoutRevision"] == current["revision"]
        admin.call(ROUTE, "PUT", original, 409)
        assert member.call(ROUTE) == other and admin.call(ROUTE) == current
        admin.call(ROUTE, "PUT", dict(current, layout=original["layout"]))
        print("PASS owner, invalid IDs, duplicate keys, idempotency, revision conflict and old API", flush=True)

        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("home_layout_browser.cjs"))
            assert "layoutSaved" in result.split("### Ran Playwright code")[0]
        saved = admin.call(ROUTE)
        assert saved["layout"]["hidden"] == [movie]
        assert len(saved["layout"]["pinned"]) == 1 and member.call(ROUTE) == other
        assert state(root) == before
        print("PASS home editor, ordering, recovery, stale tab, account and progress isolation", flush=True)

    copy = root / "down"
    rollback(root / "data/reader.sqlite3", copy / "data")
    with windows_host(copy, args.old_host) as (guest, _):
        admin.base = guest.base
        assert admin.call("/home?extended=true&works=true")["lastReadAt"] == old["lastReadAt"]
    with windows_host(copy, args.host) as (guest, _):
        admin.base = guest.base
        assert admin.call(ROUTE) == saved and state(copy) == before
        with closing(sqlite3.connect(copy / "data/reader.sqlite3")) as db:
            assert db.execute("PRAGMA user_version").fetchone() == (70,)
    print("PASS 65 -> 70 -> private copy on 65 -> 70 with layout intact")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("host", "old-host", "ffmpeg"):
        parser.add_argument("--" + name, required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
