"""Use synthetic text in an isolated library to verify vertical touch turns."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_screen_pages import sample


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    login = dict(name="馆员", password=secrets.token_hex(14))
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        member, path = sample(guest, code, login)
        other = dict(login, name="读者")
        member.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        peer.call(path+"/shelf", "PUT", dict(on=True), 204)
        peer.call(path+"/progress", "PUT", dict(page=0, offset=0, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "verticalOK" in result.split("### Ran Playwright code")[0]
    print("PASS vertical screen turns, reversal, short and diagonal drags, rotation, scroll, selection, account isolation and offline restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
