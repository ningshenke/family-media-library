"""Reorder a personal reading sequence while keeping the right book and hidden entries."""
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
from windows_organizer_all import ROUTE, change, route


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
        device = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        recent = client.call(endpoint)
        owner = recent["owner"]
        create = dict(owner=owner, change=dict(op="save", name="周末读", revision=recent["revision"]))
        client.call(directory, "POST", create)

        def record():
            return device.call(directory + "?copies=true")["lists"][0]

        def edit(op, status=200, session=client, prior=None, **fields):
            row = prior or record()
            payload = dict(owner=session.call(directory)["owner"], change=dict(
                op=op, id=row["id"], revision=row["revision"], **fields))
            return session.call(directory, "POST", payload, status)

        def verify(indices, start):
            row = record()
            assert row["list"]["items"] == [recent["list"]["items"][i] for i in indices]
            assert row["list"]["start"] == start

        def hide(index, hidden):
            change(client, ROUTE, client.call(ROUTE), op="hide", hidden=hidden, files=[files[index]])

        old = record()
        edit("inspect", 409, session=peer)
        edit("order", 409, session=peer, order=[2, 0])
        for invalid in ([], [0, 0], [1, 2, 5]):
            edit("order", 400, order=invalid)
        edit("order", order=list(range(5)))
        assert record() == old
        hide(1, True)
        edit("order", 409, prior=old, order=[2, 0])
        assert edit("inspect")["titles"] == ["小记1", "小记3", "小记47", "第3话"]
        edit("order", order=[3, 0, 2])
        verify([4, 0, 3], 1)
        hide(1, False)
        verify([4, 1, 0, 3], 2)
        hide(0, True)
        edit("order", order=[2, 1, 0])
        hide(0, False)
        verify([3, 1, 0, 4], 2)
        # Removing the current item follows the old next book, even if moved first.
        edit("order", order=[3, 0, 1])
        verify([4, 3, 1], 0)
        prior = record()
        edit("advance", session=device, index=2, book=files[1]["id"])
        edit("order", 409, prior=prior, order=[0, 1])
        verify([4, 3, 1], 2)
        edit("order", order=[1, 0])
        verify([3, 4], 0)
        view = dict(page=0, order="reverse", space="all", kind="books")
        data = client.call(route(**view))
        scope = dict(view=view, owner=owner, snapshot=data["snapshot"], items=files[:4], exclude=False)
        edit("append", 409, scope=dict(scope, snapshot="old"))
        edit("append", 409, session=peer, scope=scope)
        result = edit("append", scope=scope)
        assert result["added"] == 3 and result["skipped"] == 1
        verify([3, 4, 2, 1, 0], 0)
        prior = record()
        assert edit("append", scope=scope)["added"] == 0 and record() == prior
        edit("remove")
        client.call(directory, "POST", create)
        assert client.call(endpoint) == recent
        print("PASS hidden slot, hidden cursor, next and previous fallback, stale and private edits, append order and dedup", flush=True)
        if not args.api_only:
            with browser_session(guest.base, root, login["password"]) as run:
                report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
                assert "editedRun" in report, report[:370]
            print("PASS drag, undo, move, append, cancel, save and offline reorder conflict", flush=True)
        expected = record()
        assert client.call(endpoint) == recent and not peer.call(directory)["lists"]
    with serve(root, target) as (guest, _):
        device.base = guest.base
        assert record() == expected
        print("PASS order and position after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    parser.add_argument("--api-only", action="store_true")
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
