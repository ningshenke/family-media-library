"""Verify personal offline comic membership, recovery and isolation."""
import argparse
from pathlib import Path
import secrets
import tempfile

from offline_issue_moves import PATH, prepare, seed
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
    prepare(root)
    with serve(root, target, setup=True) as (guest, code):
        client, files, state = seed(login, guest, code)
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        owner = state["owner"]
        group = state["groups"][0]["id"]
        payload = dict(owner=owner, items=[files[4]])
        old = client.call(PATH+"?comics=1&sequence=1", "POST", payload)
        assert "issueRosters" not in old and "rosterFile" not in old["items"][0]
        query = PATH+"?sequence=1&rosters=1&comics=1&directory=1&manage=1&visibility=1"
        current = client.call(query, "POST", payload)
        assert current["issueRosters"] and current["items"][0]["rosterFile"]
        meta = current["directory"][0]["roster"]
        assert meta["total"] == 5 and meta["key"] == current["items"][0]["series"]["key"]
        assert files[2]["id"] not in str(current) and files[0]["id"] not in str(current)
        book = files[-1]["id"]
        edit = dict(roster=group, version=meta["version"], detach=[[book, 5]], append=[])

        def batch(before, changes):
            return dict(owner=before["owner"], revision=before["revision"], changes=changes)

        for bad, status in [
            (dict(edit, detach=[]), 400), (dict(edit, version="stale"), 409),
            (dict(edit, detach=[[book, 4]]), 409), (dict(edit, append=[book]), 400),
            (dict(edit, append=[files[0]["id"]]), 409), (dict(edit, append=["missing"]), 400),
            (dict(edit, append=[str(i) for i in range(200)]), 400),
        ]:
            client.call(PATH, "PUT", batch(state, [dict(file=files[1], hidden=True), bad]), status)
        move = dict(sequence=group, version=meta["version"], moves=[[book, 5, 2]])
        client.call(PATH, "PUT", batch(state, [edit, move]), 400)
        peer.call(PATH, "PUT", batch(state, [edit]), 409)
        peer.call(PATH, "PUT", batch(peer.call(route()), [edit]), 400)
        assert state == client.call(route()) and not peer.call(route())["groups"]
        print("PASS isolated roster versions, invalid slots, duplicate edits and transaction rollback")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "comicMembersOK" in result.split("### Ran Playwright code")[0], result[:200]
        assert client.call("/books/"+book)["imageY"] == 4200
        assert not peer.call(route())["groups"]
    with serve(root, target) as (guest, _):
        client.base = guest.base
        rows = client.call(query, "POST", dict(payload, items=files))["items"]
        assert [r.get("sequence", {}).get("number") for r in rows] == [2, None, 3, 1, 4]
        assert rows[2]["hidden"] and "series" not in rows[2]
        assert client.call("/books/"+book)["imageY"] == 4200
        print("PASS offline append order, undo, lost acknowledgement, conflict, hidden issue and restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
