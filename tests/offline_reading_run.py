"""Reconnect a disconnected text and comic selection without overwriting another device."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from group_reading import prepare, setup
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change, route

endpoint = ROUTE + "/reading"


def seed(guest, code, login):
    client, ids, group = setup(guest, code, login)
    names = ["小记1", "小记2", "小记3", "小记47", "第3话"]
    files = [dict(kind="books", id=ids[name]) for name in names]
    change(client, ROUTE, client.call(ROUTE), op="create", category="folder", name="周末",
           files=files[:1]+files[2:])
    view = dict(page=0, order="title", space="folder", group=group)
    data = client.call(route(**view))
    scope = dict(view=view, owner=data["owner"], snapshot=data["snapshot"], items=files, exclude=False)
    client.call(endpoint, "POST", dict(owner=data["owner"], revision="", change=dict(
        op="remember", scope=scope, index=0, book=files[0]["id"])))
    return client, files


def exercise(root, args):
    login = dict(name="sample", password=secrets.token_hex(12))
    prepare(root)
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client, files = seed(guest, code, login)
        guest.call(endpoint, "GET", None, 401)
        data = client.call(endpoint)
        account, rev = data["owner"], data["revision"]
        assert set(data) == {"owner", "revision", "list"}
        assert data["list"] == dict(start=0, items=[
            [f["id"], client.call("/books/"+f["id"])["pages"]] for f in files])
        other = dict(name="member", password=secrets.token_hex(12))
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        assert peer.call(endpoint)["list"] is None
        advance = dict(owner=account, revision=rev, change=dict(op="advance", index=3, book=files[3]["id"]))
        peer.call(endpoint, "POST", advance, 409)
        client.call(endpoint, "POST", dict(advance, change=dict(advance["change"], index=2)), 409)
        change(client, ROUTE, client.call(ROUTE), op="hide", hidden=True, files=files[1:2])
        assert client.call(endpoint)["list"] is None
        client.call(endpoint, "POST", advance, 409)
        change(client, ROUTE, client.call(ROUTE), op="hide", hidden=False, files=files[1:2])
        assert client.call(endpoint) == data
        print("PASS account, current visibility, order, lengths and index checks", flush=True)
        if args.api_only:
            return
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "offlineRunPass" in report, report[:400]
        assert client.call(endpoint)["list"] is None
        assert client.call("/books/"+files[4]["id"])["page"] == 1
        client.call(endpoint, "POST", advance, 409)
        assert client.call("/books/"+files[1]["id"])["revision"] == 0
        print("PASS disconnected cold start, missing book, text and comic, conflict choice and reconnect")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    parser.add_argument("--api-only", action="store_true")
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
