"""Group-first intake, whole-result exclusions and atomic virtual-folder moves."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import tempfile

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_home_history import seed
from windows_organizer_all import add_media, all_files, change, route, ROUTE

PREVIEW = ROUTE + "/candidates"


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    with serve(root, target, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    books, comics = seed(root, 260, 7)
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        add_media(db)

    def item(row):
        return dict(kind="books", id=row[0])

    path = route(space="all")
    with serve(root, target) as (guest, _):
        client.base = peer.base = guest.base
        state = client.call(path)
        assert state["groupIntake"]
        ids = {}
        for category, name, members in [
            ("folder", "周末", None), ("folder", "旅行", [item(books[2])]),
            ("tag", "随身", [item(books[2])]), ("tag", "搁置", [item(books[0])]),
            ("folder", "山海", list(map(item, comics[:2]))),
            ("folder", "山林", list(map(item, comics[2:4]))),
        ]:
            state = change(client, path, state, op="create", category=category, name=name, files=members)
            ids[name] = next(g["id"] for g in state["groups"] if g["name"] == name)
        for name in ("山海", "山林"):
            state = change(client, path, state, op="comicFolder", group=ids[name], enabled=True)
        state = change(client, path, state, op="hideTag", group=ids["搁置"], hidden=True)
        state = change(client, path, state, op="hide", files=[item(books[1])], hidden=True)
        request = dict(owner=state["owner"], revision=state["revision"], group=ids["周末"],
                       page=0, filter=dict(kind="books", q=""))
        guest.call(PREVIEW, "POST", request, 401)
        peer.call(PREVIEW, "POST", request, 409)
        theirs = peer.call(path)
        peer.call(PREVIEW, "POST", dict(request, owner=theirs["owner"], revision=theirs["revision"]), 400)
        pool = client.call(PREVIEW, "POST", request)
        assert pool["total"] == 258 and len(pool["files"]) == 48
        assert client.call(PREVIEW, "POST", dict(request, page=4))["snapshot"] == pool["snapshot"]
        unrestricted = dict(kind="", q="")
        assert client.call(PREVIEW, "POST", dict(request, filter=unrestricted))["total"] == 274
        assert client.call(PREVIEW, "POST", dict(request, filter=dict(kind="", q="私人副本")))["total"] == 0
        assert client.call(PREVIEW, "POST", dict(request, group=ids["旅行"]))["total"] == 257
        manual = client.call(PREVIEW, "POST", dict(request, filter=unrestricted, group=ids["山海"]))
        assert {f["id"] for f in manual["files"]} == {k for k, _ in comics[4:]}
        for name, files, status in [
            ("周末", [item(books[0])], 409), ("周末", [item(books[1])], 409),
            ("旅行", [item(books[2])], 409), ("周末", [item(books[2])] * 2, 409),
            ("周末", [item(books[2]), dict(kind="books", id="private-only")], 400),
            ("周末", all_files(pool, item(books[1])), 400),
            ("周末", all_files(client.call(route(kind="books", space="all"))), 409),
            ("旅行", all_files(pool), 409),
            ("山海", [item(comics[4]), item(comics[2])], 409),
        ]:
            change(client, path, state, status, op="intake", group=ids[name], filter=request["filter"], files=files)
        change(client, path, state, 400, op="organize", files=[item(books[2])],
               groups=[dict(group=ids["旅行"], add=False), dict(group=ids["山海"], add=True)])
        # The number of matches and organizer revision stay the same while
        # catalog metadata changes the order. A prior all-results choice is stale.
        with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
            db.execute("UPDATE books SET title=? WHERE id=?", ("AAA", books[100][0]))
        fresh = client.call(PREVIEW, "POST", request)
        assert fresh["total"] == pool["total"] and fresh["snapshot"] != pool["snapshot"]
        change(client, path, state, 409, op="intake", group=ids["周末"],
               filter=request["filter"], files=all_files(pool))
        with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
            db.execute("UPDATE books SET title=? WHERE id=?", (books[100][1], books[100][0]))
        assert client.call(path) == state
        assert client.call(route(group=ids["旅行"], space="folder"))["total"] == 1
        print("PASS visible candidates, private OPDS, manual issues, account, snapshots and rollback")
        state = change(client, path, state, op="intake", group=ids["山海"], filter=unrestricted,
                       files=[item(comics[5]), item(comics[4])])
        client.call(PREVIEW, "POST", request, 409)
        issues = client.call(route(space="folder", group=ids["山海"]))["files"]
        assert [f["id"] for f in issues] == [comics[i][0] for i in (0, 1, 5, 4)]
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_suffix(".cjs"))
            assert "groupIntakeOK" in output.split("### Ran Playwright code")[0]
        assert peer.call(path)["groups"] == []
    with serve(root, target) as (guest, _):
        client.base = guest.base
        final = client.call(path)
        groups = {g["name"]: g["id"] for g in final["groups"]}

        def entries(name):
            return {f["id"] for f in client.call(route(space="folder", group=groups[name]))["files"]}

        assert entries("周末") == set()
        assert entries("旅行") == {books[2][0], books[50][0], "a1-1", "v1-10", "a0-1"}
        assert client.call(route(space="tag", group=ids["随身"]))["total"] == 257
        assert client.call(route(space="hidden"))["total"] == 3
        assert entries("夜航") == {books[3][0]}
        assert client.call("/books/"+books[2][0])["page"] == 1
    print("PASS search, paging, review, move, all results, independent memberships and position after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
