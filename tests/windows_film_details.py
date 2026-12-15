"""Check the file bound to each play action in the Windows film sheet."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_film_resume import set_position
from windows_film_search import prepare_catalog, seed_catalog


def exercise(root, args):
    prepare_catalog(root, args.ffmpeg)
    login = dict(name="馆员", password=secrets.token_hex(14))
    other = dict(name="家人", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin, shows, cuts, single = seed_catalog(guest, code, login)
        admin.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        catalog = {v["id"]: v for v in admin.call("/videos")}
        # The latest save is the end of season one. Its successor already
        # has its own partial position, as does the other cut of the movie.
        for key, ms in [(cuts[0], 6500), (cuts[1], 23000), (single, 19000), (shows[1]["id"], 48000)]:
            set_position(admin, catalog[key], ms)
        for key, synopsis in [(cuts[0], "院线版简介"), (cuts[1], "导演版简介"),
                              (shows[2]["id"], "第二季首集简介"), (single, "群山余晖的独立简介")]:
            admin.call("/videos/" + key + "/metadata", "PUT",
                       dict(revision=0, title=catalog[key]["title"], year=2024, genre="剧情",
                            synopsis=synopsis + "。山谷中的最后一班列车，捎来了一封迟到的信。" * 7))
        before = {v["id"]: v["progress"] for v in admin.call("/videos")}
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("film_details_browser.cjs"))
            assert "fileDetailsOK" in result.split("### Ran Playwright code")[0]
    with windows_host(root, args.host) as (guest, _):
        member.base = admin.base = guest.base
        after = {v["id"]: v["progress"] for v in admin.call("/videos")}
        for key, old in before.items():
            if key == cuts[0]:
                assert 9000 <= after[key]["positionMs"] <= 10000
            elif key == shows[2]["id"]:
                assert 20000 <= after[key]["positionMs"] <= 21000
            elif key == shows[3]["id"]:
                assert 7000 <= after[key]["positionMs"] <= 8000
            else:
                assert after[key] == old, key
        assert all(v["progress"]["revision"] == 0 for v in member.call("/videos"))
        print("PASS previews, delayed synopsis, selection after favorite, cross-season continue, explicit restart, blocked autoplay, persisted per-file and per-user positions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
