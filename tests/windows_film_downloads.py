"""Check detail-to-offline transfers against synthetic releases of the same work."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_film_search import prepare_catalog, seed_catalog


def exercise(root, args):
    prepare_catalog(root, args.ffmpeg)
    group = root / "videos" / "群山来信"
    source = (group / "群山来信.S01E01.webm").read_bytes()
    for n in range(3, 49):
        if n != 44:
            (group / f"群山来信.S02E{n:02}.webm").write_bytes(source + bytes([n]))
    (group / "群山来信.S02E45.特别版.webm").write_bytes(source + b"extended")
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin, episodes, cuts, single = seed_catalog(guest, code, login)
        assert len(episodes) == 50
        latest = episodes[24]["id"]
        admin.call("/videos/" + latest + "/progress", "PUT",
                   dict(positionMs=15000, durationMs=48000, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("film_downloads_browser.cjs"))
            assert "filmDownloadsOK" in result.split("### Ran Playwright code")[0]
        progress = {v["id"]: v["progress"] for v in admin.call("/videos")}
        assert progress[latest]["positionMs"] == 21000 and progress[latest]["revision"] > 1
        assert progress[episodes[0]["id"]]["positionMs"] == 3200
        assert progress[episodes[2]["id"]]["positionMs"] == 17000
        assert progress[cuts[0]]["revision"] == progress[single]["revision"] == 0
        assert progress[cuts[1]]["positionMs"] == 12000
        print("PASS scoped series, duplicate cuts, selection review, offline play, reconnect and unchanged siblings")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
