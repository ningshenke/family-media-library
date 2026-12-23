"""Named sequences keep separate cursors and live visibility through upgrades."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from group_reading import prepare
from notebook import Client
from offline_groups import docker_host
from offline_reading_run import endpoint, seed
from reading_run import schema
from rollback_to_0_255_78 import rollback
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change, route

directory = endpoint + "/lists"


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="member", password=secrets.token_hex(12))
    prepare(root)
    with serve(root, args.old_host or target, setup=True) as (guest, code):
        client, files = seed(guest, code, login)
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        recent = client.call(endpoint)
    if args.old_host:
        assert schema(root) == 71
    with serve(root, target) as (guest, _):
        client.base = peer.base = guest.base
        device = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        owner = recent["owner"]
        assert device.call(endpoint) == recent
        guest.call(directory, "GET", None, 401)
        assert client.call(directory) == dict(owner=owner, lists=[])

        def post(c=client, status=200, **op):
            return c.call(directory, "POST", dict(owner=owner, change=op), status)

        def read():
            return device.call(directory+"?copies=true")["lists"]

        copy = dict(op="save", name="随笔", revision=recent["revision"])
        post(peer, 409, **copy)
        post(status=409, **dict(copy, revision="old"))
        post(status=400, **dict(copy, name="    "))
        first = post(**copy)
        post(status=409, **copy)
        assert read()[0]["list"] == recent["list"] and not peer.call(directory)["lists"]
        view = dict(page=0, order="reverse", space="all", kind="books")
        data = client.call(route(**view))
        scope = dict(view=view, snapshot=data["snapshot"], owner=owner, items=files[:3], exclude=False)
        post(status=409, op="create", scope=dict(scope, snapshot="old"), index=1, name="逆序")
        second = post(op="create", scope=scope, index=1, name="逆序")
        b, a = read()
        assert b["id"] == second["id"] and a["id"] == first["id"]
        assert b["list"] == dict(start=1, items=recent["list"]["items"][:3][::-1]), b
        request = dict(id=b["id"], revision=b["revision"])
        peer.call(directory, "POST", dict(owner=peer.call(directory)["owner"],
                  change=dict(request, op="remove")), 409)
        assert post(device, op="resume", **request)["title"] == "小记2"
        post(status=409, op="advance", index=2, book=files[1]["id"], **request)
        updated = post(device, op="advance", index=2, book=files[0]["id"], **request)
        post(status=409, op="remove", **request)
        request.update(updated)
        assert post(op="resume", **request)["title"] == "小记1"
        assert read()[1] == a
        source = next(g["id"] for g in client.call(ROUTE)["groups"] if g["name"] == "随身读")
        for add in [False, True]:
            change(client, ROUTE, client.call(ROUTE), op="membership", group=source, add=add, files=files[:1])
            assert read()[1] == a
            if not add:
                assert client.call(endpoint)["list"] is None
        tag = next(g["id"] for g in client.call(ROUTE)["groups"] if g["name"] == "小品")
        for hidden in [True, False]:
            change(client, ROUTE, client.call(ROUTE), op="hideTag", group=tag, hidden=hidden)
            if hidden:
                assert read()[0]["list"] is None and read()[1]["list"]["items"] == recent["list"]["items"][3:]
                assert files[0]["id"] not in str(read())
            else:
                assert read()[1] == a
        for refs in [files[:1], files[1:3]]:
            change(client, ROUTE, client.call(ROUTE), op="hide", hidden=True, files=refs)
            post(status=409, op="resume", **request)
            assert files[0]["id"] not in str(read())
        assert read()[0]["list"] is None
        assert "title" not in device.call(directory)["lists"][0]
        change(client, ROUTE, client.call(ROUTE), op="hide", hidden=False, files=files[:3])
        assert post(op="resume", **request)["title"] == "小记1"
        post(status=409, op="rename", name="随笔", **request)
        post(op="remove", **request)
        post(op="remove", id=a["id"], revision=a["revision"])
        assert not read() and client.call(endpoint) == recent
        print("PASS ownership, reversed order, hidden and restored anchors, duplicate and stale edits", flush=True)
        if not args.api_only:
            with browser_session(guest.base, root, login["password"]) as run:
                output = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
                assert "namedPass" in output, output[:500]
            assert [(r["name"], r["start"]) for r in read()] == [("夜读", 1), ("旅途", 3)]
        else:
            post(**copy)
        expected = read()
        assert device.call(endpoint) == recent and not peer.call(directory)["lists"]
    if args.old_host:
        assert schema(root) == 72
        restored = root / "prior"
        rollback(root / "data/reader.sqlite3", restored / "data")
        with windows_host(restored, args.old_host) as (guest, _):
            client.base = guest.base
            assert schema(restored) == 71 and client.call(endpoint) == recent
        with windows_host(restored, target) as (guest, _):
            device.base = guest.base
            assert schema(restored) == 72 and read() == expected
        print("PASS 71 to 72, rollback copy, old host then forward with named lists intact", flush=True)
    with serve(root, target) as (guest, _):
        device.base = guest.base
        assert read() == expected
        print("PASS independent positions after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    parser.add_argument("--old-host", type=Path)
    parser.add_argument("--api-only", action="store_true")
    args = parser.parse_args()
    if args.old_host and not args.host:
        parser.error("--old-host requires --host")
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), args)
