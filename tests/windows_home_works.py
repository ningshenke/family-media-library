"""Home cards choose a work without losing another episode or cut's progress."""
import argparse
import hashlib
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import tempfile

from PIL import Image

from browser_session import browser_session
from notebook import Client
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_film_search import prepare_catalog, seed_catalog


def exercise(root, args):
    prepare_catalog(root, args.ffmpeg)
    # A vertical poster shares the feature with the primary and episode actions.
    poster = root / "videos" / "群山来信" / "poster.webp"
    with Image.open(poster) as picture:
        portrait = picture.crop((0, 0, 350, 550))
    portrait.save(poster)
    login = dict(name="馆员", password=secrets.token_hex(16))
    second = dict(name="家人", password=secrets.token_hex(16))
    home = "/home?extended=true&works=true"
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin, shows, versions, _ = seed_catalog(guest, code, login)
        guest.call(home, status=401)
        admin.call("/users", "POST", second)
        member = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])

        def save(client, ident, ms, rev=0):
            client.call("/videos/"+ident+"/progress", "PUT", dict(positionMs=ms, durationMs=48000, revision=rev))

        save(admin, versions[0], 8500)
        save(admin, shows[2]["id"], 19600, 1)
        # Old wall-clock data must not displace either latest choice.
        with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db:
            db.execute("UPDATE video_progress SET updated_at=updated_at+120 WHERE video IN (?,?)",
                       (shows[0]["id"], versions[1]))
            db.commit()
        data = admin.call(home)
        assert len(data["videos"]) == 4
        assert [v["id"] for v in data["videoWorks"]] == [shows[2]["id"], versions[0]]
        assert "videoWorks" not in admin.call("/home?extended=true")
        assert member.call(home)["videoWorks"] == []
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("home_works.cjs"))
            assert "homeWorksOK" in result.split("### Ran Playwright code")[0]

        save(member, shows[0]["id"], 4500)
        save(member, shows[1]["id"], 48000)
        resume, = member.call(home)["videoWorks"]
        assert resume["following"][0]["id"] == shows[2]["id"]
        assert resume["following"][0]["positionMs"] == 0
        with browser_session(guest.base, root, second["password"]) as run:
            result = run(Path(__file__).with_name("home_next_episode.cjs"))
            assert "crossSeasonOK" in result.split("### Ran Playwright code")[0]

    with windows_host(root, args.host) as (guest, _):
        admin.base = member.base = guest.base
        saved = {v["id"]: v for v in admin.call("/videos")}
        assert saved[shows[2]["id"]]["series"]["favorite"]
        for ident, start in [(shows[2]["id"], 19600), (versions[0], 8500), (versions[1], 12000)]:
            assert start < saved[ident]["progress"]["positionMs"] < start + 4000
        assert saved[shows[0]["id"]]["progress"]["positionMs"] == 3200
        resumed, = member.call(home)["videoWorks"]
        assert resumed["id"] == shows[2]["id"] and 0 < resumed["positionMs"] < 5000
        save(member, shows[3]["id"], 48000)
        assert member.call(home)["videoWorks"] == []
        assert len(member.call(home)["videos"]) == 2
        assert admin.call(home)["videoWorks"][0]["id"] == versions[0]
        print("PASS grouped cards, exact cuts, first episode of next season, finale, separate members and restart", flush=True)

        # A single long series can fill an entire page of raw activity. It
        # should occupy only one home slot and not evict the earlier movie.
        folder = root/"videos"/"山海之间"
        folder.mkdir()
        data = (root/"videos"/"群山余晖.webm").read_bytes()
        for i in range(1, 27):
            (folder/f"山海之间.S01E{i:02d}.webm").write_bytes(data + bytes([i]))
        scan_video(admin)
        long_show = sorted([v for v in admin.call("/videos") if v.get("series", {}).get("title") == "山海之间"],
                           key=lambda v: v["series"]["episode"])
        assert len(long_show) == 26
        for v in long_show:
            save(admin, v["id"], 2000)
        summary = admin.call(home)
        assert len(summary["videos"]) == 24
        assert [v["id"] for v in summary["videoWorks"]] == [long_show[-1]["id"], versions[0], shows[2]["id"]]
        (folder/"山海之间.S01E26.webm").rename(root/"held.webm")
        scan_video(admin)
        assert admin.call(home)["videoWorks"][0]["id"] == long_show[-2]["id"]
        print("PASS grouping before the history limit, missing episode falls back to available file")

        prefs = admin.call("/me/home-layout")
        pinned = ["series/" + long_show[0]["series"]["id"],
                  "film/" + summary["videoWorks"][1]["versionGroup"]["id"]]
        admin.call("/me/home-layout", "PUT", dict(prefs, layout=dict(pinned=pinned, hidden=[], order=[])))
        ids = []
        for i in range(14):
            clip = data + b"extra" + bytes([i])
            (root/"videos"/f"江岸旅行{i:02d}.webm").write_bytes(clip)
            ids.append(hashlib.sha256(clip).hexdigest())
        scan_video(admin)
        for ident in ids:
            save(admin, ident, 2000)
        recent = admin.call(home)["videoWorks"]
        assert len(recent) == 12 and all(v["id"] in ids for v in recent)
        extended = admin.call(home + "&layout=true")["videoWorks"]
        assert [v["id"] for v in extended[12:]] == [long_show[-2]["id"], versions[0]]
        print("PASS two pinned works beyond the 12 most recent works and unchanged legacy response")

        # A book can outrank all media. Both earlier groups must still be
        # actionable, including a version other than the last one played.
        (root/"books"/"夜航手札.txt").write_text("第一章 归途\n"+"月光照在水面上。\n"*80, encoding="utf8")
        admin.call("/books/scan", "POST")
        book, = admin.call("/books")
        path = "/books/"+book["id"]
        admin.call(path+"/progress", "PUT", dict(page=0, offset=18, revision=0))
        prefs = admin.call("/me/home-layout")
        pins = ["books/"+book["id"], "series/"+shows[2]["series"]["id"], pinned[1]]
        admin.call("/me/home-layout", "PUT", dict(prefs, layout=dict(pinned=pins, hidden=[], order=[])))
        before = {v["id"]: v["progress"]["positionMs"] for v in admin.call("/videos") if v.get("progress")}
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("mixed_films.cjs"))
            assert "mixedFilmsOK" in result.split("### Ran Playwright code")[0]
        after = {v["id"]: v["progress"]["positionMs"] for v in admin.call("/videos") if v.get("progress")}
        for ident in [shows[0]["id"], versions[1]]:
            start = before.pop(ident)
            assert start < after.pop(ident) < start+4000
        assert after == before and admin.call(path)["offset"] == 18
        print("PASS pinned reading, pick another season and edition, independent saved positions")



if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
