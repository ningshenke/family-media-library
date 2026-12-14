"""Verify media search scopes using an isolated library on the packaged host."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from windows_appearance import seed
from windows_comic_upgrade import windows_host
from windows_film_search import prepare_catalog, seed_catalog
from windows_sound import prepare as prepare_audio


def exercise(root, args):
    prepare_catalog(root, args.ffmpeg)
    prepare_audio(root)
    login = dict(name="馆员", password=secrets.token_hex(15))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client, *_ = seed_catalog(guest, code, login)
        seed(client)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("media_search_browser.cjs"))
            assert "mediaLookupOK" in result.split("### Ran Playwright code")[0]
        print("PASS single media field, episode, album, artist, queue, audiobook, scope change and return")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
