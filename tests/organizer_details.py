"""Exercise saved positions, touch gestures and personal file details on both hosts."""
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
from windows_organizer_all import add_media, change, route
from windows_organizer_pages import ROUTE, fixture


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    with serve(root, target, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    books = fixture(root, 130)
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        add_media(db)
        db.execute("UPDATE books SET title=? WHERE id=?",
                   ("长书名" + "A" * 120 + "<em>尾声</em>", books[88][0]))
        uid, = db.execute("SELECT id FROM users WHERE name='sample'").fetchone()
        db.execute("UPDATE books SET format='epub' WHERE id=?", (books[63][0],))
        db.execute("INSERT INTO epub_layouts VALUES(?, '[0,3,1,2,4,5,6,7,8,9]')", (books[63][0],))
        db.execute("UPDATE books SET format='cbz' WHERE id=?", (books[64][0],))
        # Only the index exists. Mark these synthetic publications as having
        # no embedded art so the cover worker won't try to open an original.
        db.executemany("INSERT INTO book_source_covers(book,image) VALUES(?,NULL)",
                       ((books[index][0],) for index in (63, 64)))
        for index in (61, 63, 64):
            db.execute("INSERT INTO progress(user_id,book,page,offset,revision,updated_at) VALUES(?,?,3,1,1,100)",
                       (uid, books[index][0]))
        db.execute("INSERT INTO video_progress VALUES(?,'v1-2',3712000,4000000,1,100)", (uid,))
        for album, item in [("小径", "a0-1"), ("微风", "a1-2")]:
            db.execute("INSERT INTO audio_progress VALUES(?,?,?,61200,120000,1,100)", (uid, album, item))

    home = route(positions="true")
    with serve(root, target) as (guest, _):
        client.base = peer.base = guest.base
        guest.call(home, status=401)
        client.call(ROUTE + "?positions=true", status=400)
        assert all("resume" not in f for f in client.call(ROUTE)["files"])
        assert client.call(home)["snapshot"] == client.call(route())["snapshot"]
        assert client.call(route(q="私人副本", positions="true"))["total"] == 0
        for q, key, point in [("000061", books[61][0], dict(displayPage=3)),
                              ("000063", books[63][0], dict(displayPage=1)),
                              ("000064", books[64][0], dict(displayPage=3)),
                              ("旅行", "v1-2", dict(positionMs=3712000, durationMs=4000000)),
                              ("小径", "a0-1", dict(positionMs=61200, durationMs=120000)),
                              ("微风", "a1-2", dict(positionMs=61200, durationMs=120000))]:
            path = route(positions="true", q=q)
            found = client.call(path)
            assert {f["id"]: f["resume"] for f in found["files"] if "resume" in f} == {key: point}
            assert all("resume" not in f for f in peer.call(path)["files"])
            plain = client.call(route(q=q))
            assert plain["snapshot"] == found["snapshot"]
            assert all("resume" not in f for f in plain["files"])
        before = client.call(home)
        for category, name in [("tag", "远山"), ("folder", "周末"), ("folder", "长途")]:
            before = change(client, home, before, op="create", category=category, name=name,
                            files=[dict(kind="books", id=books[61][0])])
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_suffix(".cjs"))
            assert "detailsOK" in output.split("### Ran Playwright code")[0]
        assert not peer.call(home)["groups"]
    print("PASS saved positions, EPUB order, audio chapter, account isolation, touch selection and details")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
