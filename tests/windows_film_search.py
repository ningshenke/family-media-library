"""Exercise signed-in mixed video results on a disposable Windows host."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from originals import scan_video
from windows_cinema import prepare
from windows_comic_upgrade import windows_host


def prepare_catalog(root, ffmpeg):
    prepare(root, ffmpeg)
    video=root/"videos"
    group=video/"群山来信"
    data=(group/"群山来信.S01E01.webm").read_bytes()
    for title in ("群山余晖", "原版", "加长"):
        (video/(title+".webm")).write_bytes(data+title.encode())
    (group/"poster.webp").write_bytes((Path(__file__).resolve().parents[1]/"web/reading-room.webp").read_bytes())
    (video/"群山余晖-poster.webp").write_bytes((group/"poster.webp").read_bytes())


def seed_catalog(guest, code, login):
    admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
    scan_video(admin)
    films=admin.call("/videos")
    shows=sorted([v for v in films if v.get("series")], key=lambda v:(v["series"]["season"],v["series"]["episode"]))
    movies={v["title"]:v["id"] for v in films if not v.get("series")}
    versions=[movies["原版"],movies["加长"]]
    group=secrets.token_hex(16)
    admin.call("/video-versions/"+group,"PUT",dict(title="群山回响", members=[
        dict(video=v,label=t) for v,t in zip(versions,["院线版","导演版"])],expected={}))
    for ident,ms in [(shows[0]["id"],3200),(shows[2]["id"],17000),(versions[1],12000)]:
        admin.call("/videos/"+ident+"/progress","PUT",dict(positionMs=ms,durationMs=48000,revision=0))
    return admin,shows,versions,movies["群山余晖"]


def hits(client, text):
    groups = client.call("/library-search?" + urlencode(dict(kind="videos", q=text)))["groups"]
    return {e["title"]: e for e in groups[0]["items"]}


def exercise(root, args):
    prepare_catalog(root, args.ffmpeg)
    login = dict(name="馆员", password=secrets.token_hex(14))
    guest_user = dict(name="家人", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client, shows, versions, movie = seed_catalog(guest, code, login)
        client.call("/users", "POST", guest_user)
        member = Client(guest.base, guest.call("/auth/login", "POST", guest_user)["token"])
        # Simulate a clock adjustment. The older episode has a later timestamp
        # but never became the most recent viewing in watch_history.
        with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db:
            db.execute("UPDATE video_progress SET updated_at=updated_at+120 WHERE video=?", (shows[0]["id"],))
            db.commit()
        before = hits(client, "群山")
        assert len(before) == 3 and before["群山来信"]["id"] == shows[2]["id"]
        assert before["群山回响"]["id"] == versions[1]
        assert before["群山回响"]["watch"]["positionMs"] == 12000
        assert before["群山来信"]["detail"] == "2 季 · 4 集"
        assert before["群山余晖"]["id"] == movie
        specific, = hits(client, "群山 S01E02").values()
        assert not specific["watch"]["whole"] and specific["id"] == shows[1]["id"]
        fresh = hits(member, "群山")
        assert fresh["群山来信"]["id"] == shows[0]["id"] and fresh["群山回响"]["id"] == versions[0]
        assert all(not e["watch"]["positionMs"] and "originalPath" not in e for e in fresh.values())
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("film_search_browser.cjs"))
            assert "searchFilmOK" in result.split("### Ran Playwright code")[0]
    with windows_host(root, args.host) as (guest, _):
        client.base = member.base = guest.base
        after = hits(client, "群山")
        assert after["群山来信"]["id"] == shows[1]["id"]
        assert after["群山回响"]["id"] == versions[0]
        items = {v["id"]: v for v in client.call("/videos")}
        assert items[shows[1]["id"]]["series"]["favorite"]
        assert items[versions[0]]["favorite"] and not items[versions[1]]["favorite"]
        assert items[versions[1]]["progress"]["positionMs"] == 12000
        assert 19000 <= items[versions[0]]["progress"]["positionMs"] <= 22000
        assert items[shows[2]["id"]]["progress"]["positionMs"] == 17000
        assert items[shows[3]["id"]]["progress"]["positionMs"] >= 8000
        assert 26000 <= items[shows[1]["id"]]["progress"]["positionMs"] <= 29000
        assert hits(member, "群山") == fresh
        assert all(not v["favorite"] and not v.get("series", {}).get("favorite")
                   for v in member.call("/videos"))
        # Completed episode at the end of season 1. An aggregate search
        # must start season 2 and leave the completed position intact.
        member.call("/videos/" + shows[1]["id"] + "/progress", "PUT",
                    dict(positionMs=48000, durationMs=48000, revision=0))
        with browser_session(guest.base, root, guest_user["password"]) as run:
            result = run(Path(__file__).with_name("film_search_next.cjs"))
            assert "nextSeasonOK" in result.split("### Ran Playwright code")[0]
        history = {v["id"]: v["progress"] for v in member.call("/videos")}
        assert history[shows[1]["id"]]["positionMs"] == 48000
        assert history[shows[2]["id"]]["positionMs"] > 0
        assert history[shows[3]["id"]]["revision"] == 0
        print("PASS playback order, search details, seasons, editions, favorites, return, restart and member isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
