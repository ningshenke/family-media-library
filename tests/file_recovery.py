"""Exercise authenticated file location recovery after a reload on both hosts."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_organizer_all import change, route
from windows_organizer_pages import ROUTE, fixture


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
    path = ROUTE + "/restore"
    with serve(root, target) as (guest, _):
        client.base = peer.base = guest.base
        home = route()
        refs = [dict(kind="books", id=key) for key, _ in books]
        data = change(client, home, client.call(home), op="create", category="folder",
                      name="秋日", files=refs)
        group = data["groups"][0]["id"]
        scope = dict(space="folder", group=group, page=0, order="series", positions=True)
        body = dict(owner=data["owner"], view=scope, anchor=refs[110])
        guest.call(path, "POST", body, 401)
        peer.call(path, "POST", body, 409)
        for invalid in [dict(space="hidden", group=None), dict(page=None), dict(order="")]:
            client.call(path, "POST", dict(body, view=dict(scope, **invalid)), 400)
        moved = client.call(path, "POST", body)
        assert moved["page"] == 2 and moved["files"][14]["id"] == refs[110]["id"]
        assert moved["snapshot"] == client.call(route(page=2, group=group, space="folder"))["snapshot"]
        reverse = client.call(path, "POST", dict(body, view=dict(scope, order="reverse", page=2)))
        assert reverse["page"] == 0 and reverse["files"][19]["id"] == refs[110]["id"]
        for term in ("000010", "私人副本"):
            request = dict(body, view=dict(scope, q=term, space="all", group=None))
            filtered = client.call(path, "POST", request)
            assert filtered["total"] == (1 if term == "000010" else 0)
            assert not any(f["id"] in (refs[110]["id"], "private-only") for f in filtered["files"])
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_suffix(".cjs"))
            assert "recoveryOK" in output.split("### Ran Playwright code")[0]
        assert not peer.call(home)["groups"]
    print("PASS filtered ID relocation, reload with current membership, hidden space, draft and login isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
