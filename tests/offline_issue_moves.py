"""Exercise partial offline comic moves on an installed host or Docker."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from comic_groups import picture
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_organizer_all import change, route

PATH = "/me/organizer/copies"


def prepare(root):
    for n in range(1, 6):
        path = root / "books" / f"卷{n}" / f"散篇{n}.cbz"
        path.parent.mkdir(parents=True)
        with ZipFile(path, "w") as z:
            for i in range(3):
                z.writestr(f"{i}.png", picture(25+4*n+i))


def seed(login, guest, code):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    assert not client.call("/books/scan", "POST", timeout=70)["failed"]
    data = client.call(route())
    ids = {f["title"]: f["id"] for f in data["files"]}
    files = [dict(kind="books", id=ids[f"散篇{n}"]) for n in range(1, 6)]
    state = change(client, route(), data, op="create", category="folder", name="山行", files=files)
    group = state["groups"][0]["id"]
    state = change(client, route(), state, op="comicFolder", group=group, enabled=True)
    state = change(client, route(), state, op="hide", hidden=True, files=files[2:3])
    return client, files, state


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
        old = client.call(PATH+"?comics=1", "POST", payload)
        assert "sequence" not in old["items"][0] and "issueOrder" not in old
        fresh = client.call(PATH+"?comics=1&sequence=1", "POST", payload)
        seq = fresh["items"][0]["sequence"]
        assert fresh["issueOrder"] and seq["group"] == group and seq["total"] == seq["number"] == 5
        assert fresh["items"][0]["series"]["order"] == 3
        assert files[2]["id"] not in str(fresh) and files[0]["id"] not in str(fresh)
        book = files[4]["id"]
        edit = dict(sequence=group, version=seq["version"], moves=[[book, 5, 2]])
        def batch(before, changes):
            return dict(owner=before["owner"], revision=before["revision"], changes=changes)

        for bad, status in [
            (dict(edit, moves=[]), 400), (dict(edit, moves=[[book, 5, 6]]), 400),
            (dict(edit, version="stale"), 409), (dict(edit, moves=[[book, 4, 1]]), 409),
            (dict(edit, moves=[[book, 5, 2], [book, 5, 1]]), 409),
            (dict(edit, moves=[[book, 5, 1]] * 200), 400),
        ]:
            client.call(PATH, "PUT", batch(state, [dict(file=files[1], hidden=True), bad]), status)
        client.call(PATH, "PUT", batch(state, [edit, edit]), 400)
        peer.call(PATH, "PUT", batch(state, [edit]), 409)
        peer.call(PATH, "PUT", batch(peer.call(route()), [edit]), 400)
        assert state == client.call(route())
        assert not peer.call(route())["groups"]
        print("PASS manual slots, legacy reads, stale order, batch rollback and member isolation")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "issueMovesOK" in result.split("### Ran Playwright code")[0], result[:200]
        assert client.call("/books/"+book)["imageY"] == 4200
        client.call(PATH, "PUT", batch(state, [edit]), 409)
    with serve(root, target) as (guest, _):
        client.base = guest.base
        rows = client.call(PATH+"?comics=1&sequence=1", "POST", dict(payload, items=files))["items"]
        assert [r["sequence"]["number"] for r in rows] == [3, 4, 5, 1, 2]
        assert rows[2]["hidden"] and "series" not in rows[2]
        assert client.call("/books/"+book)["imageY"] == 4200
        print("PASS offline projection, lost reply, conflict review, original pages and order after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
