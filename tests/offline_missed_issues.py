"""Account-specific offline comic gaps and explicit recovery of a missing copy."""
import argparse
import hashlib
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from comic_series import pdf
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare
from windows_organizer_all import change, route


def exercise(root, args):
    folder = prepare(root, 9, with_directory=True)
    (folder / "第003话.pdf").write_bytes(pdf(.37))
    (folder / "第011话.pdf").write_bytes(pdf(.41))
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="second", password=secrets.token_hex(12))
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        assert not client.call("/books/scan", "POST", timeout=60)["failed"]
        chapters = client.call("/comic-series")[0]["chapters"]
        ids = {c["number"]: c["book"] for c in chapters}

        def path(n):
            return "/books/"+ids[n]

        def ref(n):
            return dict(kind="books", id=ids[n])

        for n, mark in [(4, "reading"), (5, "finished"), (9, "reading")]:
            client.call(path(n)+"/shelf", "PUT", dict(on=True), 204)
            client.call(path(n)+"/reading-status", "PUT", dict(mark=mark, revision=0))
        client.call(path(7)+"/progress", "PUT", dict(page=0, imageY=1500, revision=0))
        state = change(client, route(), client.call(route()), op="hide", hidden=True, files=[ref(2)])
        url = "/me/organizer/copies?comics=1"
        payload = dict(owner=state["owner"], items=[ref(1), ref(7)])
        assert "issueGuides" not in client.call(url, "POST", payload)
        url += "&issueGuides=1"
        fresh = client.call(url, "POST", payload)
        guide, = fresh["issueGuides"]
        assert guide["numbers"] == [None, 1, 3, 3, 4, 5, 6, 7, 8, 9, 11], guide
        assert guide["states"] == "nnnnrfnpnrn", guide
        assert guide["key"] == fresh["items"][0]["series"]["key"]
        visible = client.call("/comic-series?offline=1")[0]["chapters"]
        digest = "".join(f"{c['number'] or ''}:{c['book']}\n" for c in visible).encode()
        assert guide["version"] == hashlib.sha256(digest).hexdigest()
        assert ids[2] not in str(fresh) and all(v not in str(guide) for v in ids.values())
        assert "issueGuides" not in client.call(url, "POST", dict(payload, items=[ref(2)]))
        peer.call(url, "POST", payload, 409)
        second, = peer.call(url, "POST", dict(payload, owner=peer.call(route())["owner"]))["issueGuides"]
        assert 2 in second["numbers"] and set(second["states"]) == {"n"}
        print("PASS private guides, marks, page zero, hidden, sparse and duplicate issues, legacy API")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "missedOK" in result.split("### Ran Playwright code")[0], result[:230]
        assert client.call(path(7))["imageY"] == 1500
        assert all(client.call(path(n))["revision"] == 0 for n in (1, 3, 6, 8))
        print("PASS offline reload, remote/local states, narrow screen, stale catalog, download and offline read")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
