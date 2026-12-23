"""Exercise My Files header paging and personal group lookup on both hosts."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_organizer_all import change, route
from windows_organizer_pages import fixture


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    with serve(root, target, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    books = fixture(root, 130)
    home = route()
    with serve(root, target) as (guest, _):
        client.base = peer.base = guest.base
        before = client.call(home)
        for category, name in [("tag", "北山"), ("tag", "南山"), ("folder", "清单")]:
            before = change(client, home, before, op="create", category=category, name=name)
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_suffix(".cjs"))
            assert "navigationOK" in output.split("### Ran Playwright code")[0]
        assert not peer.call(home)["groups"]
    with serve(root, target) as (guest, _):
        client.base = guest.base
        group = next(g for g in client.call(home)["groups"] if g["name"] == "云海 Book 3")
        contents = client.call(route(space="folder", group=group["id"]))
        assert [f["id"] for f in contents["files"]] == [books[i][0] for i in (4, 48, 96)]
    print("PASS compact paging, keyboard jump, scroll, directory lookup, peer isolation and saved members")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
