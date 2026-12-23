"""Bulk offline selection, version matching and concurrent visibility changes."""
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
    folder = prepare(root, 52, with_directory=True)
    (folder / "第003话.pdf").write_bytes(pdf(.37))
    (folder / "第025话.pdf").write_bytes(pdf(.47, padding=2*1024*1024))
    (folder / "第055话.pdf").write_bytes(pdf(.41))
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

        for n, mark in [(7, "reading"), (5, "finished")]:
            client.call(path(n)+"/shelf", "PUT", dict(on=True), 204)
            client.call(path(n)+"/reading-status", "PUT", dict(mark=mark, revision=0))
        client.call(path(30)+"/progress", "PUT", dict(page=0, imageY=1500, revision=0))
        state = change(client, route(), client.call(route()), op="hide", hidden=True, files=[ref(2), ref(50)])
        url = "/me/organizer/copies?comics=1"
        payload = dict(owner=state["owner"], items=[ref(1), ref(30)])
        assert "issueGuides" not in client.call(url, "POST", payload)
        url += "&issueGuides=1"
        assert "bindings" not in client.call(url, "POST", payload)["issueGuides"][0]
        url += "&issueKeys=1"
        guide, = client.call(url, "POST", payload)["issueGuides"]
        visible = client.call("/comic-series?offline=1")[0]["chapters"]
        assert 2 not in guide["numbers"] and 50 not in guide["numbers"]
        assert guide["bindings"] == [hashlib.sha256((guide["key"]+":"+c["book"]).encode()).hexdigest()
                                     for c in visible]
        assert not any(c["book"] in str(guide) for c in visible)
        peer.call(url, "POST", payload, 409)
        print("PASS legacy directory, exact file bindings, account and hidden scope")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "batchOK" in result.split("### Ran Playwright code")[0], result[:230]
        assert client.call(path(30))["imageY"] == 1500
        assert all(client.call(path(n))["revision"] == 0 for n in (1, 3, 4, 6, 29))
        print("PASS range, multi-selection, review, duplicate files, hide during review and offline restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
