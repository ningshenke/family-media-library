"""Verify offline folder conversion, recovery and isolation."""
import argparse
from pathlib import Path
import secrets
import tempfile

from offline_issue_moves import PATH, prepare, seed
from browser_session import browser_session
from comic_series import pdf
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_organizer_all import route, change


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    prepare(root)
    (root / "books/散篇10.pdf").write_bytes(pdf(.71))
    with serve(root, target, setup=True) as (guest, code):
        client, files, state = seed(login, guest, code)
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        owner = state["owner"]
        group = state["groups"][0]["id"]
        query = PATH+"?sequence=1&rosters=1&conversion=1&comics=1&directory=1&manage=1&visibility=1"
        book = files[-1]["id"]
        payload = dict(owner=owner, items=[files[4]])
        legacy = client.call(query.replace("&conversion=1", ""), "POST", payload)
        assert "conversion" not in legacy["directory"][0] and "issueConversion" not in legacy
        state = change(client, route(), state, op="moveIssue", group=group, item=book, position=1)
        data = client.call(query, "POST", payload)
        assert data["issueConversion"] and data["items"][0]["convertSlots"] == [[group, 5]]
        assert data["items"][0]["sequence"]["number"] == 1
        directory = data["directory"][0]
        assert directory["conversion"]["total"] == 5 and directory["conversion"]["blocked"] is None
        assert files[2]["id"] not in str(data) and "散篇3" not in str(data)
        assert files[3]["id"] not in str(directory)
        disable = dict(convert=group, enabled=False, version=directory["roster"]["version"])
        enable = dict(convert=group, enabled=True, version=directory["conversion"]["version"])
        assert disable["version"] != enable["version"]

        def batch(before, *changes):
            return dict(owner=before["owner"], revision=before["revision"], changes=changes)

        member = dict(file=files[0], group=group, member=False)
        for edits, code in [
            ([disable, disable], 400), ([enable], 409),
            ([dict(disable, version="stale")], 409), ([disable, member], 400),
            ([member, disable], 400), ([disable, dict(remove=group)], 400),
        ]:
            client.call(PATH, "PUT", batch(state, dict(file=files[0], hidden=True), *edits), code)
        peer.call(PATH, "PUT", batch(state, disable), 409)
        peer.call(PATH, "PUT", batch(peer.call(route()), disable), 409)
        assert client.call(route()) == state and not peer.call(route())["groups"]
        client.call(PATH, "PUT", batch(state, disable))
        ordinary = client.call(route())
        client.call(PATH, "PUT", batch(ordinary, dict(file=files[0], hidden=True),
                                       dict(enable, version=disable["version"])), 409)
        assert ordinary == client.call(route())
        client.call(PATH, "PUT", batch(ordinary, enable))
        change(client, route(), client.call(route()), op="moveIssue", group=group, item=book, position=1)
        # Another account can order the same book independently. Numeric
        # title ordering must agree across the file browser, preview and PUT.
        data = peer.call(route())
        tenth = dict(kind="books", id=next(f["id"] for f in data["files"] if f["title"] == "散篇10"))
        picks = [tenth, files[1]]
        data = change(peer, route(), data, op="create", category="folder", name="独立", files=picks)
        dest = data["groups"][0]["id"]
        check = dict(owner=data["owner"], items=picks)
        preview = peer.call(query, "POST", check)
        assert [r["convertSlots"] for r in preview["items"]] == [[[dest, 2]], [[dest, 1]]]
        meta = preview["directory"][0]["conversion"]
        assert meta["blocked"] is None
        # Catalog metadata is shared, organizer revisions are private.
        # A title edit can invalidate the order without touching the folder.
        path = "/books/"+tenth["id"]+"/metadata"

        def rename(title):
            client.call(path, "PATCH", dict(revision=client.call(path)["revision"], changes=dict(title=title)))

        rename("散篇1")
        newer = peer.call(query, "POST", check)
        assert newer["revision"] == data["revision"] and newer["items"][0]["convertSlots"] == [[dest, 1]]
        create = dict(convert=dest, enabled=True, version=meta["version"])
        peer.call(PATH, "PUT", batch(data, create), 409)
        assert not peer.call(query, "POST", check)["directory"][0]["manual"]
        rename("散篇10")
        peer.call(PATH, "PUT", batch(data, create))
        ready = peer.call(query, "POST", check)
        assert [r["sequence"]["number"] for r in ready["items"]] == [2, 1]
        assert ready["directory"][0]["roster"]["version"] == meta["version"]
        data = change(peer, route(), peer.call(route()), op="create", category="folder", name="重叠", files=picks)
        overlap = peer.call(query, "POST", check)
        assert next(g["conversion"]["blocked"] for g in overlap["directory"] if g["name"] == "重叠") == "assigned"
        print("PASS natural 2/10 order, PDF and CBZ, overlapping ordinary folder")
        print("PASS partial preview, hidden slot, incompatible edits, stale ordering, rollback and isolation")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "conversionOK" in result.split("### Ran Playwright code")[0], result[:200]
        assert client.call("/books/"+book)["imageY"] == 4200
        assert peer.call(route()) == data
    with serve(root, target) as (guest, _):
        client.base = guest.base
        rows = client.call(query, "POST", dict(payload, items=files))["items"]
        assert [r.get("sequence", {}).get("number") for r in rows] == [1, 2, 3, 4, 5]
        assert rows[2]["hidden"] and "series" not in rows[2]
        assert client.call("/books/"+book)["imageY"] == 4200
        print("PASS offline conversion, undo, lost acknowledgement, conflict, hidden issue and restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
