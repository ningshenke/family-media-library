"""Fill an ordered reading list while retaining existing full copies and excerpts."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from group_reading import prepare
from notebook import Client
from offline_groups import docker_host
from offline_reading_run import endpoint, seed
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change, route
from windows_organizer_pages import fixture


def exercise(root, args):
    prepare(root)
    login = dict(name="sample", password=secrets.token_hex(12))
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client, files = seed(guest, code, login)
        other = dict(name="second", password=secrets.token_hex(12))
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        path = ROUTE + "/downloads"
        data = client.call(endpoint)
        reading = dict(owner=data["owner"], revision=data["revision"])
        request = dict(reading=reading, offset=0)
        guest.call(path, "POST", request, 401)
        peer.call(path, "POST", request, 409)
        client.call(path, "POST", dict(request, reading=dict(reading, revision="old")), 409)
        preview = client.call(path, "POST", request)
        assert preview["total"] == 5 and preview["next"] is None
        assert preview["owner"] == data["owner"] and preview["readingGroup"]
        assert [m["id"] for m in preview["items"]] == [f["id"] for f in files]
        assert all(m["kind"] == "books" and "path" not in m for m in preview["items"])
        assert preview["items"][-1]["comic"]
        assert client.call(path, "POST", dict(request, offset=3))["items"] == preview["items"][3:]
        change(client, ROUTE, client.call(ROUTE), op="hide", hidden=True, files=files[1:2])
        client.call(path, "POST", request, 409)
        change(client, ROUTE, client.call(ROUTE), op="hide", hidden=False, files=files[1:2])
        assert client.call(endpoint) == data
        print("PASS exact order, no paths, pagination, hidden, stale and cross-account denials", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "filledRun" in result, result[:320]
        client.call(path, "POST", request, 409)
        assert client.call(endpoint)["list"] == data["list"]
        assert client.call("/books/"+files[1]["id"])["revision"] == 0
        assert client.call("/books/"+files[3]["id"])["offset"] == 100
        print("PASS preserve full and partial copies, select gaps, resume after interruption and read offline")


def large_preview(root, host):
    # Use an isolated pre-indexed catalog. No original text is fetched here.
    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        token = guest.call("/auth/setup", "POST", dict(login, code=code))["token"]
        Client(guest.base, token).call("/users", "POST", dict(name="other", password=secrets.token_hex(12)))
    rows = fixture(root, 517)
    with windows_host(root, host) as (guest, _):
        client = Client(guest.base, token)
        view = dict(page=0, order="title", space="all", kind="books")
        meta = client.call(route(**view))
        exclude = {0, 513}
        items = [dict(kind="books", id=rows[i][0]) for i in sorted(exclude)]
        expected = [book for i, (book, _) in enumerate(rows) if i not in exclude]
        scope = dict(owner=meta["owner"], snapshot=meta["snapshot"], view=view, exclude=True, items=items)
        remember = dict(op="remember", scope=scope, index=512, book=expected[512])
        result = client.call(endpoint, "POST", dict(owner=meta["owner"], revision="", change=remember))
        reading = dict(owner=meta["owner"], revision=result["revision"])
        path = ROUTE + "/downloads"
        first = client.call(path, "POST", dict(reading=reading, offset=0))
        assert first["total"] == 515 and first["next"] == 512 and first["readingGroup"] is None
        second = client.call(path, "POST", dict(reading=reading, offset=first["next"]))
        assert second["next"] is None and len(second["items"]) == 3
        assert [m["id"] for m in first["items"] + second["items"]] == expected
        # A change beyond the first page must invalidate even offset zero.
        change(client, ROUTE, client.call(ROUTE), op="hide", hidden=True,
               files=[dict(kind="books", id=expected[-1])])
        client.call(path, "POST", dict(reading=reading, offset=0), 409)
        print("PASS 515 ordered books, exclusions at page boundary, hidden tail invalidates first page")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), args)
    if args.host:
        with tempfile.TemporaryDirectory() as tmp:
            large_preview(Path(tmp), args.host)
