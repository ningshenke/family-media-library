"""Exercise per-account Home display choices on the packaged server."""
import argparse
from pathlib import Path
import secrets
import tempfile

from windows_home import Client, browser_session, prepare, seed, windows_host
from windows_home_layout import state


def exercise(root, args):
    film = prepare(root, args.ffmpeg.resolve(), illustrated=True)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        other = dict(login, name="家人")
        admin.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        seed(admin, film)
        for book in admin.call("/books"):
            if book["format"] == "txt":
                admin.call("/books/" + book["id"] + "/shelf", "PUT", dict(on=True), 204)
                if book["title"] == "青鸟":
                    member.call("/books/" + book["id"] + "/progress", "PUT", dict(page=0, offset=6, revision=0))
        member.call("/videos/" + film + "/progress", "PUT", dict(positionMs=5200, durationMs=24000, revision=0))

        def snapshot():
            # Thumbnail generation may finish in parallel with the browser.
            # Compare personal rows directly, including history and playback.
            return state(root), [(client.call("/home"), client.call("/me/home-layout"))
                                 for client in (admin, member)]

        before = snapshot()
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("home_focus_browser.cjs"))
            assert "focusedOK" in result.split("### Ran Playwright code")[0]
        assert before == snapshot()
        print("PASS single card, menu placement, full shelf, width and user isolation, retained playback and layout")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
