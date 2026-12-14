"""Check the mixed home page using a temporary library and generated media."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home import prepare, seed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        film = prepare(root, args.ffmpeg.resolve(), illustrated=True)
        login = dict(name="馆员", password=secrets.token_hex(14))
        with windows_host(root, args.host, setup=True) as (guest, code):
            client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
            client.call("/users", "POST", dict(login, name="家人"))
            seed(client, film)
            with browser_session(guest.base, root, login["password"]) as run:
                result = run(Path(__file__).with_name("home_compact_browser.cjs"))
                assert "compactOK" in result.split("### Ran Playwright code")[0]
            print("PASS compact and expanded home, responsive tiles, direct book, video, audio and player continuity")
