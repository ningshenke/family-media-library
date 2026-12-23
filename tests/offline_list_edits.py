"""Edit a partially downloaded reading list, survive a restart and reconcile by ID."""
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


def example(guest, code, login):
    client, files = seed(guest, code, login)
    recent = client.call(endpoint)
    owner = recent["owner"]
    client.call(directory, "POST", dict(owner=owner, change=dict(
        op="save", name="行囊", revision=recent["revision"])))
    row = client.call(directory)["lists"][0]
    client.call(directory, "POST", dict(owner=owner, change=dict(
        op="order", id=row["id"], revision=row["revision"], order=[0, 1, 3, 4])))
    return client, files, recent


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="member", password=secrets.token_hex(12))
    prepare(root)
    with serve(root, target, setup=True) as (guest, code):
        client, files, recent = example(guest, code, login)
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        owner = recent["owner"]
        ids = [f["id"] for f in files]
        copies = directory+"?copies=true"
        before = client.call(copies)
        assert before["offlineEdit"] and not peer.call(copies)["lists"]
        row = before["lists"][0]
        operation = dict(op="syncOrder", id=row["id"], revision=row["revision"],
                         order=[0, 4, 1, 2, 3], added=[ids[2]], book=ids[2])

        def post(request, status, session=client):
            return session.call(directory, "POST", dict(
                owner=session.call(directory)["owner"], change=request), status)

        post(operation, 409, peer)
        for changes, status in [
                (dict(book=ids[4], order=[4, 1]), 409), (dict(order=[4, 4]), 409),
                (dict(added=[ids[0]]), 409), (dict(added=["unknown"]), 409),
                (dict(order=[0, 1]), 409), (dict(order=[0, 7]), 400),
                (dict(order=[4, 0, 0]), 400), (dict(revision="expired"), 409)]:
            post(dict(operation, **changes), status)
            assert client.call(copies) == before
        fork = dict(op="saveCopy", name="副本", books=[ids[1], ids[2]], book=ids[1])
        for hidden in (True, False):
            change(client, ROUTE, client.call(ROUTE), op="hide", hidden=hidden, files=files[2:3])
            if hidden:
                post(operation, 409)
                post(fork, 409)
            assert client.call(copies) == before
        post(dict(fork, books=[ids[1]]*2), 409)
        result = post(fork, 200)
        assert result["list"]["items"] == recent["list"]["items"][1:3]
        post(fork, 409)
        post(dict(op="remove", id=result["id"], revision=result["revision"]), 200)
        assert client.call(copies) == before
        print("PASS atomic rollback after invalid order or cursor, hidden additions, duplicate and account checks", flush=True)
        if not args.api_only:
            with browser_session(guest.base, root, login["password"]) as run:
                report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
                assert "offlineEditPass" in report, report[:320]
            print("PASS partial list, reconnect after lost reply, conflict fork and explicit discard", flush=True)
        else:
            post(operation, 200)
            post(operation, 409)
        after = client.call(copies)
        assert not peer.call(copies)["lists"] and client.call(endpoint) == recent
    with serve(root, target) as (guest, _):
        client.base = guest.base
        assert client.call(copies) == after
        print("PASS server restart and independent recent list")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    parser.add_argument("--api-only", action="store_true")
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
