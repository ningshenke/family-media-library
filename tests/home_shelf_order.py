"""Check compact Home pages and custom cover batches against the complete shelf order."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from comic_series import docker_host
from notebook import Client
from shelf_volumes import HOME, PAGE, prepare
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change
from windows_organizer_pages import request

BATCH = HOME + "&compact=1&preview="


def setup(admin, books):
    change(admin, ROUTE, admin.call(ROUTE), op="hide", hidden=True, files=[dict(kind="books", id=books[6][0])])
    admin.call("/books/"+books[5][0]+"/progress", "PUT", dict(page=0, offset=0, revision=0))


def ids(data):
    col = data["columns"]["book"].index("id")
    return {b[col] if isinstance(b, list) else b["id"] for b in data["books"]}


def verify(admin, other, books):
    setup(admin, books)
    for suffix in ["&shelfMode=test", "&shelfMode=covers&direction=random", "&shelfMode=list&order=random",
                   "&shelfMode=list&volume=0", "&shelfMode=covers&query=test"]:
        admin.call(BATCH+"0"+suffix, status=400)
    admin.call(HOME+"&shelfMode=list", status=400)
    peer = other.call(BATCH+"0&shelfMode=list")
    assert peer["shelfWindow"] is None and books[6][0] in ids(peer)
    old, full_size, _ = request(admin, HOME)
    assert "shelfWindow" not in old and len(old["books"]) >= 10000

    def key(i):
        return "book/"+books[i][0]

    def get(mode, at, **options):
        path = BATCH+str(at)+"&"+urlencode(dict(shelfMode=mode, **options))
        data, size, _ = request(admin, path)
        window = data["shelfWindow"]
        assert window["mode"] == mode and window["total"] == 9999 and "volume" not in data
        assert len(data["books"]) <= 110 and size < full_size//40
        keys = ids(data)
        assert books[6][0] not in keys and "private-only" not in keys
        assert {books[5][0], "issue1", "issue18", "new11"} <= keys
        assert len(data["series"][0]["chapters"]) == 18 and "layoutRevision" in data
        return window, size

    first, list_size = get("list", 0)
    group = first["rows"][0]
    assert group["key"].startswith("series/") and group["subset"] == [0, 8, 17]
    assert first["rows"][1]["key"] == key(9998)
    last, _ = get("list", 99999)
    assert last["page"] == 138 and last["rows"][-1]["key"] == key(1)
    anchored, _ = get("list", 0, anchor=key(61))
    assert anchored["page"] == (9999-61)//72 and dict(key=key(61)) in anchored["rows"]
    for order, direction in [("added", "asc"), ("title", "desc"), ("read", "asc"), ("author", "default")]:
        opts = dict(order=order, direction=direction)
        for at in [0, 61, 138]:
            actual, _ = get("list", at, **opts)
            expected = admin.call(PAGE+str(at)+"&"+urlencode(opts), timeout=45)["volume"]
            assert actual["rows"] == expected["rows"] and actual["page"] == expected["page"] == at
            assert not actual["gaps"]
    # Expand skipped runs in work order. The same-named series and standalone
    # book must occupy different slots, including across a batch boundary.
    ascending = [key(i) for i in range(9999) if i != 6]
    for direction in ("asc", "desc"):
        expected = ascending.copy() if direction == "asc" else list(reversed(ascending))
        addr = PAGE+"0&"+urlencode(dict(order="title", direction=direction, anchor=group["key"]))
        page = admin.call(addr, timeout=45)["volume"]
        slot = next(i for i, r in enumerate(page["rows"]) if r["key"] == group["key"] and r["duplicate"])
        expected.insert(page["page"]*72+slot, group["key"])
        for at in [0, 4925, 9990]:
            batch, cover_size = get("covers", at, order="title", direction=direction)
            slots = [r["key"] for r in batch["rows"]]
            assert len(slots) == len(set(slots)) and group["key"] in slots
            for gap in reversed(batch["gaps"]):
                pos = gap["before"]
                slots[pos:pos] = [None]*gap["count"]
            assert len(slots) == len(expected)
            assert all(a is None or a == b for a, b in zip(slots, expected)), (direction, at, slots[:6])
            assert slots[at] and slots[0]
    print("Response bytes: full", full_size, "compact", list_size, "sorted covers", cover_size)
    print("PASS Home order, missing timestamps, recent book, comic subset, hidden, private and second member")


def exercise(root, serve, host):
    login = dict(name="sample", password=secrets.token_hex(12))
    peer = dict(name="other", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", peer)
        other = Client(guest.base, guest.call("/auth/login", "POST", peer)["token"])
    books = prepare(root)
    with serve(root, host) as (guest, _):
        admin.base = other.base = guest.base
        guest.call(BATCH+"0&shelfMode=list", status=401)
        guest.call(BATCH+"0&shelfMode=covers", status=401)
        verify(admin, other, books)
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_name("home_shelf_order_browser.cjs")).split("### Ran Playwright code")[0]
            assert "homeOrderOK" in output, output[:300]
            print(output[:300])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--host", type=Path)
    group.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), windows_host if args.host else docker_host, args.host or args.image)
