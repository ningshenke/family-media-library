"""Verify offline comic collection creation, recovery and isolation."""
import argparse
from pathlib import Path
import secrets
import tempfile

from offline_issue_moves import PATH, seed
from offline_comic_transfer import QUERY, prepare_pair
from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_organizer_all import route


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    prepare_pair(root)
    with serve(root, target, setup=True) as (guest, code):
        client, files, state = seed(login, guest, code)
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        owner = state["owner"]
        payload = dict(owner=owner, items=files)
        assert "issueCreation" not in client.call(PATH+"?sequence=1", "POST", payload)
        assert client.call(QUERY, "POST", payload)["issueCreation"]
        ids = {f["title"]: f["id"] for f in state["files"]}
        chapters = [ids["散篇7"], ids["散篇6"]]
        create = dict(collection=-5000000000001234, name="晚读", chapters=chapters)
        book = files[4]["id"]

        def batch(before, *changes):
            return dict(owner=before["owner"], revision=before["revision"], changes=changes)

        for bad, status in [
            (dict(create, name="山行"), 400), (dict(create, name="a/b"), 400),
            (dict(create, chapters=chapters[:1]), 400), (dict(create, chapters=chapters*2), 400),
            (dict(create, collection=12), 400), (dict(create, chapters=chapters+[book]), 409),
            (dict(create, chapters=chapters+["missing"]), 400),
            (dict(create, chapters=[str(i) for i in range(200)]), 400),
        ]:
            client.call(PATH, "PUT", batch(state, dict(file=files[1], hidden=True), bad), status)
        client.call(PATH, "PUT", batch(state, create, dict(create, collection=create["collection"]-1)), 400)
        peer.call(PATH, "PUT", batch(state, create), 409)
        assert state == client.call(route()) and not peer.call(route())["groups"]
        p = batch(peer.call(route()), create)
        peer.call(PATH, "PUT", p)
        peer.call(PATH, "PUT", p, 409)
        rows = peer.call(QUERY, "POST", dict(owner=p["owner"], items=[dict(kind="books", id=c) for c in chapters]))["items"]
        assert [r["sequence"]["number"] for r in rows] == [1, 2]
        assert client.call(route()) == state
        print("PASS mixed PDF / image folder creation, invalid order, stale revision, rollback and account isolation")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "creationOK" in result.split("### Ran Playwright code")[0], result[:200]
        assert client.call("/books/"+book)["imageY"] == 4200
        assert len(peer.call(route())["groups"]) == 1
    with serve(root, target) as (guest, _):
        client.base = guest.base
        rows = client.call(QUERY, "POST", dict(payload, items=files))["items"]
        assert [r.get("sequence", {}).get("number") for r in rows] == [None, 2, None, 3, 1]
        assert rows[2]["hidden"] and "series" not in rows[2]
        assert client.call("/books/"+book)["imageY"] == 4200
        print("PASS offline collection creation, undo, lost acknowledgement, conflict, hidden issue and restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
