"""Exercise the film wall, progress filters and list on a disposable native server."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_film_resume import set_position
from windows_film_search import prepare_catalog, seed_catalog


def exercise(root, args):
    prepare_catalog(root, args.ffmpeg)
    files = root / "videos"
    data = (files / "群山余晖.webm").read_bytes()
    for index in range(72):
        (files / f"旅行日记{index:03}.webm").write_bytes(data + bytes([index]))
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin, shows, cuts, movie = seed_catalog(guest, code, login)
        admin.call("/users", "POST", dict(login, name="读者"))
        catalog = {v["id"]: v for v in admin.call("/videos")}
        set_position(admin, catalog[movie], 48000)
        set_position(admin, catalog[shows[2]["id"]], 48000)
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_name("film_wall_browser.cjs"))
            assert "filmWallOK" in output.split("### Ran Playwright code")[0]
    with windows_host(root, args.host) as (guest, _):
        admin.base = guest.base
        videos = admin.call("/videos")
        positions = {v["id"]: v["progress"]["positionMs"] for v in videos}
        assert positions[cuts[1]] > 12000 and positions[cuts[0]] == 0
        assert [positions[v["id"]] for v in shows[::2]] == [3200, 48000]
        assert all(0 < positions[v["id"]] < 5000 for v in shows[1::2])
        assert positions[movie] == 48000
        for title in ("旅行日记000", "旅行日记071"):
            assert any(v["title"] == title and positions[v["id"]] > 0 for v in videos)
        print("PASS wall paging, progress, list, shortcuts, account isolation and saved targets after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
