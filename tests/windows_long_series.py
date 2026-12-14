"""Exercise the long-series browser and completed movies on a temporary server."""
import argparse
from pathlib import Path
import secrets
import sqlite3
import tempfile

from browser_session import browser_session
from notebook import Client
from originals import scan_video
from windows_cinema import prepare
from windows_comic_upgrade import windows_host


def exercise(root, args):
    prepare(root, args.ffmpeg)
    group = root / "videos" / "群山来信"
    source = (group / "群山来信.S01E01.webm").read_bytes()
    for n in range(3, 89):
        if n != 75:
            (group / f"群山来信.S02E{n:02}.webm").write_bytes(source + bytes([n]))
    (group / "群山来信.S02E80.特别版.webm").write_bytes(source + b"extended")
    (root / "videos" / "长夏.webm").write_bytes(source + b"summer")
    account = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        scan_video(admin)
        videos = admin.call("/videos")
        movie, = [v for v in videos if not v.get("series")]
        episodes = [v for v in videos if v.get("series")]
        assert len({v["series"]["id"] for v in episodes}) == 1 and len(episodes) == 90
        prior, last = [next(v for v in episodes if name in v["title"]) for name in ("S02E73", "S02E74")]
        for v in [movie, prior, last]:
            admin.call("/videos/" + v["id"] + "/progress", "PUT",
                       dict(positionMs=48000, durationMs=48000, revision=0))
        # Reproduce a tie even on a slow machine. Only this temporary fixture
        # is in use. Keep both the history order and the progress records.
        with sqlite3.connect(root / "data" / "reader.sqlite3") as db:
            db.execute("UPDATE video_progress SET updated_at=1000")
        db.close()
        ranked = {v["id"]: v["watchOrder"] for v in admin.call("/videos")}
        assert ranked[last["id"]] > ranked[prior["id"]] > ranked[movie["id"]] > 0
        path = "/videos/" + movie["id"] + "/metadata"
        admin.call(path, "PUT", dict(revision=admin.call(path)["revision"], title=None, genre="剧情",
                                     year=2024, synopsis="<b>河流尽头</b>" + "山川与海洋。" * 65))
        with browser_session(guest.base, root, account["password"]) as run:
            result = run(Path(__file__).with_name("long_series_browser.cjs"))
            assert "seriesOK" in result.split("### Ran Playwright code")[0]
        catalog = admin.call("/videos")
        watched = {v["title"]: v["watchOrder"] for v in catalog}
        assert watched["群山来信.S02E77"] > watched["群山来信.S02E76"] > ranked[last["id"]]
        for v in catalog:
            if v["id"] in [movie["id"], prior["id"], last["id"]]:
                assert v["progress"]["revision"] == 1 and v["progress"]["positionMs"] == 48000
            elif "S02E76" in v["title"] or "S02E77" in v["title"]:
                assert v["progress"]["positionMs"] > 0, v["title"]
            else:
                assert v["progress"]["revision"] == 0, v["title"]
        assert any("S02E80" in v["title"] and v["favorite"] for v in catalog)
        print("PASS 90 episode files, missing number, duplicate, favorites, completed movie and player progress")

        # A gap in the numbering (75) differs from a missing, previously
        # watched episode (76). Only move the temporary generated fixture.
        missing = next(v for v in catalog if "S02E76" in v["title"])
        cut = next(v for v in catalog if "S02E80" in v["title"] and v["favorite"])
        admin.call("/videos/" + cut["id"] + "/progress", "PUT",
                   dict(positionMs=7000, durationMs=48000, revision=0))
        original = group / "群山来信.S02E76.webm"
        parked = root / "unmounted.webm"
        original.rename(parked)
        scan_video(admin)
        with browser_session(guest.base, root, account["password"]) as run:
            result = run(Path(__file__).with_name("episode_states_browser.cjs"))
            assert "statesOK" in result.split("### Ran Playwright code")[0]
        parked.rename(original)
        scan_video(admin)
        restored, = admin.call("/videos?id=" + missing["id"])
        assert restored["available"] and restored["progress"] == missing["progress"]
        print("PASS missing episode, independent edition positions, restored original ID and saved position")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
