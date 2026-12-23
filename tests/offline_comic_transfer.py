"""Move downloaded chapters between guarded personal collections on Windows and Docker."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from comic_groups import picture
from comic_series import pdf
from notebook import Client
from offline_groups import docker_host
from offline_issue_moves import PATH, prepare, seed
from windows_comic_upgrade import windows_host
from windows_organizer_all import change, route

QUERY = PATH+"?sequence=1&rosters=1&comics=1&directory=1&manage=1&visibility=1"


def prepare_pair(root):
    prepare(root)
    (root / "books/散篇6.pdf").write_bytes(pdf(.23))
    folder = root / "books/散篇7"
    folder.mkdir()
    for n in range(3):
        (folder / f"{n}.png").write_bytes(picture(120+n))


def seed_pair(login, guest, code):
    client, files, state = seed(login, guest, code)
    src = state["groups"][0]["id"]
    ids = {f["title"]: f["id"] for f in state["files"]}
    files.extend(dict(kind="books", id=ids[f"散篇{n}"]) for n in (6, 7))
    state = change(client, route(), state, op="create", name="远游", category="folder", files=files[5:])
    dst = next(g["id"] for g in state["groups"] if g["name"] == "远游")
    state = change(client, route(), state, op="comicFolder", group=dst, enabled=True)
    for kind in ("tag", "folder"):
        state = change(client, route(), state, op="create", name="周末"+kind, category=kind, files=files[4:5])
    return client, files, state, src, dst


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    prepare_pair(root)
    with serve(root, target, setup=True) as (guest, code):
        client, files, state, src, dst = seed_pair(login, guest, code)
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        payload = dict(owner=state["owner"], items=files)
        snapshot = client.call(QUERY, "POST", payload)
        assert snapshot["issueTransfers"]
        assert "issueTransfers" not in client.call(PATH+"?sequence=1", "POST", payload)
        book = files[4]["id"]

        def plan(data, origin, dest, slots):
            versions = {g["id"]: g["roster"]["version"] for g in data["directory"] if g["manual"]}
            return dict(relocate=origin, into=dest, version=versions[origin], targetVersion=versions[dest],
                        issues=[[files[n-1]["id"], pos] for n, pos in slots])

        def batch(before, *changes):
            return dict(owner=before["owner"], revision=before["revision"], changes=changes)

        edit = plan(snapshot, src, dst, [(5, 5), (2, 2)])
        for bad, status in [
            (dict(edit, issues=[]), 400), (dict(edit, version="old"), 409),
            (dict(edit, targetVersion="old"), 409), (dict(edit, into=src), 400),
            (dict(edit, issues=[[book, 2]]), 409), (dict(edit, issues=[[book, 5]]*2), 400),
            (dict(edit, issues=[[str(n), n] for n in range(201)]), 400),
        ]:
            client.call(PATH, "PUT", batch(state, dict(file=files[0], hidden=True), bad), status)
        for group in (src, dst):
            move = dict(sequence=group, version=edit["version"], moves=[[book, 5, 2]])
            for changes in ((edit, move), (move, edit)):
                client.call(PATH, "PUT", batch(state, *changes), 400)
        peer.call(PATH, "PUT", batch(state, edit), 409)
        peer.call(PATH, "PUT", batch(peer.call(route()), edit), 400)
        assert client.call(QUERY, "POST", payload) == snapshot
        # Empty a mixed PDF/image-directory destination, then restore its original order.
        mixed = plan(snapshot, dst, src, [(6, 1), (7, 2)])
        client.call(PATH, "PUT", batch(snapshot, mixed))
        fresh = client.call(QUERY, "POST", payload)
        assert all(f["sequence"]["group"] == src for f in fresh["items"])
        client.call(PATH, "PUT", batch(fresh, plan(fresh, src, dst, [(6, 6), (7, 7)])))
        assert client.call(QUERY, "POST", payload)["items"] == snapshot["items"]
        print("PASS source rollback after stale destination, dual locks, account and mixed-format round trip")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "comicTransferOK" in result.split("### Ran Playwright code")[0], result[:240]
        assert not peer.call(route())["groups"]
    with serve(root, target) as (guest, _):
        client.base = guest.base
        rows = client.call(QUERY, "POST", payload)["items"]
        assert [r["sequence"]["group"] for r in rows] == [src, dst, src, src, dst, dst, dst]
        assert [r["sequence"]["number"] for r in rows] == [2, 4, 3, 1, 3, 1, 2]
        assert rows[2]["hidden"] and "series" not in rows[2]
        assert set(rows[4]["groups"]) == (set(snapshot["items"][4]["groups"])-{src}) | {dst}
        assert client.call("/books/"+book)["imageY"] == 4200
        print("PASS chosen order, two local directories, undo, lost reply, conflict, tag and folder after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
