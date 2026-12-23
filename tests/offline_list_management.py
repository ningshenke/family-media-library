"""Reconcile list creation, rename and removal without touching originals or other members."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from group_reading import prepare
from named_reading import directory
from notebook import Client
from offline_groups import docker_host
from offline_reading_run import endpoint, seed
from windows_comic_upgrade import windows_host
from windows_organizer_all import change, ROUTE


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="member", password=secrets.token_hex(12))
    prepare(root)
    with serve(root, target, setup=True) as (guest, code):
        client, files = seed(guest, code, login)
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        copies = directory + "?copies=true"
        before = client.call(copies)
        assert before["offlineManage"] and not before["lists"]
        recent = client.call(endpoint)
        keys = [f["id"] for f in files]

        def post(edit, status=200, who=client):
            return who.call(directory, "POST", dict(owner=who.call(directory)["owner"], change=edit), status)

        identity = secrets.token_hex(16)
        create = dict(op="saveCopy", id=identity, name="随身", books=keys[:2], book=keys[1])
        for invalid in ("", "f" * 31, "z" * 32, "abc/def", "f" * 120):
            post(dict(create, id=invalid), 400)
        assert client.call(copies) == before
        row = post(create)
        assert row["id"] == identity and row["start"] == 1
        post(dict(create, name="不能覆盖"), 409)
        post(dict(create, name="跨账号"), 409, peer)
        edit = dict(op="syncOrder", id=identity, name="改名", revision=row["revision"],
                    order=[2, 1, 0], added=[keys[2]], book=keys[1])
        post(edit, 409, peer)
        post(dict(edit, book=keys[3]), 409)
        post(dict(edit, name="   "), 400)
        assert client.call(copies)["lists"] == [row]
        edited = post(edit)
        assert edited["name"] == "改名" and edited["list"]["items"] == recent["list"]["items"][:3][::-1]
        post(dict(op="remove", id=identity, revision=row["revision"]), 409)
        change(client, ROUTE, client.call(ROUTE), op="hide", hidden=True, files=files[:3])
        hidden = client.call(copies)["lists"][0]
        assert hidden["list"] is None
        renamed = post(dict(edit, name="空投影", order=[], added=[], book=None, revision=hidden["revision"]))
        assert renamed["list"] is None and renamed["name"] == "空投影"
        change(client, ROUTE, client.call(ROUTE), op="hide", hidden=False, files=files[:3])
        visible = client.call(copies)["lists"][0]
        assert visible["list"] == edited["list"]
        post(dict(op="remove", id=identity, revision=visible["revision"]))
        assert client.call(copies) == before
        print("PASS client ID validation, isolation, hidden slots, rename with order and rollback", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "managedListsPass" in report, report[:400]
        assert not peer.call(copies)["lists"] and client.call(endpoint)["list"] is None
        after = client.call(copies)
        assert [r["name"] for r in after["lists"]] == ["同名"]
        print("PASS offline create and rename, uncertain writes, conflicts, undo and removal", flush=True)
    with serve(root, target) as (guest, _):
        client.base = guest.base
        assert client.call(copies) == after
        assert all(client.call("/books/" + book)["pages"] > 0 for book in keys)
        print("PASS restarted list directory and original books")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
