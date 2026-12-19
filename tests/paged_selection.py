"""A complete shelf draft must not shift after rescans, a hide or another device's edit."""
import argparse
import base64
from contextlib import closing
import json
from pathlib import Path
import secrets
import sqlite3
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from comic_series import docker_host
from notebook import Client
from shelf_volumes import prepare
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change
from windows_organizer_pages import request

SHELF = "/books?view=home&volume=0&picking=1"
LIBRARY = "/books?view=library&volume=0&picking=1"
COMMIT = "/library/browse/commit"
REVIEW = "/library/browse/review"


def slots(encoded):
    return {i*8+j for i, byte in enumerate(base64.b64decode(encoded)) for j in range(8) if byte & (1 << j)}


def draft(pick, action="remove", omit=()):
    bits = bytearray(base64.b64decode(pick["matches"]))
    for slot in omit:
        bits[slot//8] &= ~(1 << (slot % 8))
    return dict(action=action, revision=pick["revision"], bits=base64.b64encode(bits).decode())


def shelf(client):
    return {b["id"] for b in client.call("/books", timeout=60) if b["onShelf"]}


def check(admin, other, books):
    def page(path=SHELF, **options):
        data = admin.call(path + "&" + urlencode(options), timeout=45)
        return data["volume"]["pick"]

    data, size, _ = request(admin, SHELF)
    pick = data["volume"]["pick"]
    assert pick["size"] == 10002 and len(slots(pick["matches"])) == 10002
    assert len(pick["slots"]) == 74 and size < 50000
    all_items = draft(pick)
    print("First selection page", size, "bytes, save", len(json.dumps(all_items)), "bytes")
    admin.call(SHELF.replace("picking=1", "picking=2"), status=400)
    admin.call(COMMIT, "POST", dict(all_items, bits="!"), 400)
    admin.call(COMMIT, "POST", dict(all_items, bits=""), 400)
    admin.call(COMMIT, "POST", dict(all_items, bits=base64.b64encode(bytes([255])*1251).decode()), 400)
    admin.call(COMMIT, "POST", dict(all_items, action="add"), 409)
    other.call(COMMIT, "POST", all_items, 409)
    other.call(REVIEW, "POST", dict(draft=all_items, query="", offset=0), 409)
    assert page(query="000061")["revision"] == pick["revision"]
    assert page(kind="comic", group="tag:云")["slots"]["issue9"] == pick["slots"]["issue9"]
    assert slots(page(kind="comic", group="tag:云")["matches"]) == {pick["slots"][s] for s in ("issue9", "issue18")}
    available = page(LIBRARY, kind="comic")
    assert len(slots(available["matches"])) == 16  # 15 issues and one separate album
    assert not slots(page(LIBRARY, member="on")["matches"])
    assert slots(page(LIBRARY, query="第12话")["matches"]) == {available["slots"]["issue12"]}
    for offset, length in [(0, 60), (60, 60), (10000, 2)]:
        result = admin.call(REVIEW, "POST", dict(draft=all_items, query="", offset=offset))
        assert result["total"] == 10002 and len(result["rows"]) == length
        assert [r["id"] for r in result["rows"]] == list(range(offset, offset+length))
    result = admin.call(REVIEW, "POST", dict(draft=all_items, query="第 ９ 话", offset=0), timeout=60)
    assert result["total"] == 1 and "第9话" in result["rows"][0]["name"]
    first = books[0][0]
    expected = {key for key, _ in books[:-1]} | {"issue1", "issue9", "issue18"}
    admin.call("/books/"+first+"/shelf", "PUT", dict(on=False), 204)
    admin.call(COMMIT, "POST", all_items, 409)
    admin.call(SHELF + "&revision=" + all_items["revision"], status=409)
    assert shelf(admin) == expected-{first}
    admin.call("/books/"+first+"/shelf", "PUT", dict(on=True), 204)
    hidden = books[6][0]
    state = change(admin, ROUTE, admin.call(ROUTE), op="create", category="tag", name="随后隐藏",
                   files=[dict(kind="books", id=hidden)])
    tag = next(row["id"] for row in state["groups"] if row["name"] == "随后隐藏")
    state = change(admin, ROUTE, state, op="hideTag", group=tag, hidden=True)
    admin.call(COMMIT, "POST", all_items, 409)
    assert page()["size"] == 10001 and not slots(page(query="000006")["matches"])
    assert shelf(admin) == expected-{hidden}
    change(admin, ROUTE, state, op="hideTag", group=tag, hidden=False)
    assert shelf(admin) == expected
    print("PASS membership, review pages, filtered comic slots, stale revisions, hidden tag, no shifted edits")
    admin.call("/books/"+books[61][0]+"/progress", "PUT", dict(page=1, offset=0, revision=0))
    # A generated trigger aborts after thousands of rows. No partial change may persist.
    admin.call(COMMIT, "POST", all_items, 500, timeout=60)
    assert shelf(admin) == expected
    remove = draft(pick, omit=[pick["slots"]["issue1"]])
    assert admin.call(COMMIT, "POST", remove, timeout=60)["changed"] == 10001
    admin.call(COMMIT, "POST", remove, 409)
    assert shelf(admin) == {"issue1"}
    additions = page(LIBRARY, kind="text", query="合成藏书")
    assert admin.call(COMMIT, "POST", draft(additions, "add"), timeout=60)["changed"] == 10000
    assert shelf(admin) == {key for key, _ in books} | {"issue1"}
    assert shelf(other) == {hidden}
    print("PASS injected write error, transaction rollback, 10001 removals, 10000 additions and replay rejection")


def exercise(root, serve, host):
    login = dict(name="sample", password=secrets.token_hex(12))
    peer = dict(name="other", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", peer)
        other = Client(guest.base, guest.call("/auth/login", "POST", peer)["token"])
    books = prepare(root)
    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        db.execute("""CREATE TRIGGER interrupt_batch BEFORE DELETE ON shelf WHEN OLD.book='issue1'
                   AND (SELECT count(*) FROM shelf WHERE user_id=OLD.user_id)<1000
                   BEGIN SELECT RAISE(ABORT,'simulated interrupted write'); END""")
    with serve(root, host) as (guest, _):
        admin.base = other.base = guest.base
        guest.call(COMMIT, "POST", dict(action="remove", revision="", bits=""), 401)
        check(admin, other, books)
    with serve(root, host) as (guest, _):
        admin.base = guest.base
        assert len(shelf(admin)) == 10001 and admin.call("/books/"+books[61][0])["page"] == 1
        print("PASS restarted shelf and reading position")
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_name("paged_selection_browser.cjs")).split("### Ran Playwright code")[0]
            assert "selectionPagesOK" in output, output[:300]
            print(output[:300])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--host", type=Path)
    group.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), windows_host if args.host else docker_host, args.host or args.image)
