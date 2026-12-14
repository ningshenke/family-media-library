"""Exercise the music player with a disposable library and generated local songs."""
import argparse
from pathlib import Path
import secrets
import shutil
import tempfile

from browser_session import browser_session
from music_lists import detail, edit
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_embedded_art import artwork
from windows_sound import add_lyrics, prepare, seed


def exercise(root, args):
    prepare(root)
    add_lyrics(root)
    (root/'music/港湾/cover.png').write_bytes(artwork(0))
    login = dict(name="馆员", password=secrets.token_hex(12))
    with windows_host(root, args.host, setup=True) as (guest, code):
        user, _, _, songs = seed(guest,code,login)
        for title in ["纸船","山雀","晚风"]:
            edit(user,"queue","add",track=songs[title])
        other = dict(name="家人",password=secrets.token_hex(12))
        user.call("/users","POST",other)
        family = Client(guest.base,guest.call("/auth/login","POST",other)["token"])
        with browser_session(guest.base,root,login["password"]) as run:
            try:
                assert "playerActionsOK" in run(Path(__file__).with_name("player_actions_browser.cjs"))
            finally:
                if args.screens:
                    for image in root.glob("player*.png"):
                        shutil.copyfile(image,args.screens/image.name)
        original = ["潮声","林间","纸船","山雀","晚风"]
        assert [t["title"] for t in detail(user)["tracks"]] == original
        assert [t["title"] for t in detail(user,"favorites")["tracks"]] == ["潮声"]
        playlist, = [p for p in user.call("/music/lists")["lists"] if p["name"]=="晚间"]
        assert [t["title"] for t in detail(user,playlist["id"])["tracks"]] == ["潮声"]
        assert not detail(family,"favorites")["tracks"] and not detail(family)["tracks"]
        print("PASS player layout, favorites, playlist captured before track advance, queue search, seek and isolation")
    with windows_host(root, args.host) as (guest,_):
        second = Client(guest.base,guest.call("/auth/login","POST",login)["token"])
        assert [t["title"] for t in detail(second,"favorites")["tracks"]] == ["潮声"]
        assert [t["title"] for t in detail(second,playlist["id"])["tracks"]] == ["潮声"]
        print("PASS second login after restart recovers favorite and playlist")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--screens", type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp),parser.parse_args())
