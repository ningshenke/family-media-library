"""Compare a paged home with the complete private shelf on disposable data."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home_books import HOME, measure, wire, add_comics
from windows_organizer_pages import fixture

PREVIEW = HOME + "&preview="


def check_batch(reader, full, focus):
    data = reader.call(PREVIEW + str(focus))
    assert data["series"] == full["series"]
    expected = sorted((b for b in full["books"] if b["onShelf"]),
                      key=lambda b: (b["shelf"]["addedAt"], b["shelf"]["addedOrder"]), reverse=True)
    loaded = sorted((b for b in data["books"] if b["onShelf"]),
                    key=lambda b: (b["shelf"]["addedAt"], b["shelf"]["addedOrder"]), reverse=True)
    # Reconstruct every slot and compare it with the unsliced order.
    slots = [b["id"] for b in loaded]
    for gap in reversed(data.get("shelfGaps", [])):
        at = gap["before"]
        slots[at:at] = [None] * gap["count"]
    assert len(slots) == len(expected)
    assert all(key is None or key == row["id"] for key, row in zip(slots, expected))
    assert len(data["books"]) <= 110
    return data


def exercise(root, args):
    login = dict(name="sample", password=secrets.token_hex(15))
    other = dict(name="other", password=secrets.token_hex(12))
    with windows_host(root, args.host, setup=True) as (guest, code):
        reader = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        reader.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    assert args.size >= 180
    titles = fixture(root, args.size)
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.executemany("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,1000)",
                       ((uid, key) for key, _ in titles))
    with windows_host(root, args.host) as (guest, _):
        reader.base = member.base = guest.base
        guest.call(PREVIEW + "0", status=401)
        reader.call(PREVIEW + "-1", status=400)
        full = measure(reader, HOME, "all shelved")
        assert "shelfGaps" not in full and len(full["books"]) == args.size
        wire(reader, HOME, "all shelved")
        batch = measure(reader, PREVIEW + "0", "preview")
        wire(reader, PREVIEW + "0", "preview")
        assert len(batch["books"]) == 84 and batch["shelfGaps"] == [
            dict(before=84, count=args.size-84, offset=72)]
        for focus in (0, 72, args.size//2, args.size-13):
            data = check_batch(reader, full, focus)
            assert titles[-13-focus][0] in {b["id"] for b in data["books"]}
        assert "shelfGaps" not in member.call(PREVIEW + "0")
        print("PASS first, middle and last batch, tied timestamps, legacy and other member")
        if args.browser:
            with browser_session(guest.base, root, login["password"]) as run:
                output = run(Path(__file__).with_name("shelf_batches_browser.cjs"))
                assert "batchesOK" in output.split("### Ran Playwright code")[0], output[:350]
            print("PASS row navigation, retry, rotation, full shelf pages, search, return and selection")
        else:
            reader.call("/books/" + titles[61][0] + "/progress", "PUT", dict(page=0, offset=0, revision=0))
        route = "/me/organizer?page=0"
        state = reader.call(route)
        hidden = {titles[i][0] for i in (5, 40, -1, -75)}
        change = dict(op="hide", hidden=True, files=[dict(kind="books", id=key) for key in hidden])
        reader.call(route, "PUT", dict(owner=state["owner"], revision=state["revision"], change=change))
    add_comics(root)
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        db.executemany("INSERT INTO shelf(user_id,book,added_at) VALUES(?,?,?)",
                       ((uid, f"issue{i}", 500 if i % 2 else 1500) for i in range(1, 19)))
    with windows_host(root, args.host) as (guest, _):
        reader.base = guest.base
        full = reader.call(HOME)
        for focus in (0, args.size//2, args.size-8):
            data = check_batch(reader, full, focus)
            ids = {b["id"] for b in data["books"]}
            assert not ids & hidden and "private-only" not in ids
            assert {f"issue{i}" for i in range(1, 19)} <= ids
            assert titles[61][0] in ids
        print("PASS series members, reading records, hidden entries and private OPDS")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--size", type=int, default=10000)
    parser.add_argument("--browser", action="store_true")
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
