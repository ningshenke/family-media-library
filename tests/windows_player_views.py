"""Check player and mini-player interaction on a temporary, packaged server."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from music_lists import detail
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_embedded_art import artwork
from windows_sound import add_lyrics, prepare, seed


def exercise(root, host):
    prepare(root)
    add_lyrics(root)
    (root / "music/港湾/cover.png").write_bytes(artwork(0))
    login = dict(name="馆员", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        admin, books, _, _ = seed(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("player_views_browser.cjs"))
            assert "musicViewsOK" in result.split("### Ran Playwright code")[0]
        assert [t["title"] for t in detail(admin)["tracks"]] == ["潮声", "林间"]
        print("PASS horizontal swipes, visible transport, square cover, live cue, keyboard, queue shortcut and cleanup")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("spoken_player_browser.cjs"))
            assert "spokenPlayerOK" in result.split("### Ran Playwright code")[0]
    with windows_host(root, host) as (guest, _):
        client = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        grant = client.call("/audiobooks/" + books["山居笔记"] + "/play", "POST")
        plan = Client(guest.base, grant["control"]).call("/listen")
        assert plan["playFrom"]["chapter"] == plan["chapters"][54]["id"]
        assert abs(plan["playFrom"]["positionMs"] - 12000) < 250
        print("PASS chapter search, cancel, precise jump, mini shortcut and persisted position after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
