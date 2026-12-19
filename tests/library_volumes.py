"""Compare full and work-paged galleries on a disposable multi-user library."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from comic_series import docker_host
from notebook import Client
from title_picker import seed, sample
from windows_comic_upgrade import windows_host
from windows_home_books import add_comics
from windows_organizer_all import ROUTE, change

PAGE = "/books?view=library&volume="


def page(client, index=0, **conditions):
    return client.call(PAGE + str(index) + "&" + urlencode(conditions))


def exercise(root, serve, host):
    login = dict(name="sample", password=secrets.token_hex(12))
    peer = dict(name="other", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", peer)
        other = Client(guest.base, guest.call("/auth/login", "POST", peer)["token"])
    books = seed(root)
    last = books[-1][0]
    with serve(root, host) as (guest, _):
        admin.base = other.base = guest.base
        guest.call(PAGE+"0", status=401)
        admin.call(PAGE+"0&kind=image", status=400)
        admin.call(PAGE+"0&order=invalid", status=400)
        admin.call(PAGE+"-1", status=400)
        legacy, size = sample(admin, "/books")
        first, paged = sample(admin, PAGE+"0")
        assert paged < size / 70 and len(first["books"]) == 72
        assert [b["id"] for b in legacy] == [b[0] for b in books]
        assert first["volume"]["total"] == 10000
        for idx in [0, 1, 70, 137, 138, 9999]:
            data = page(admin, idx)
            at = min(idx, 138)
            expected = legacy[72*at:72*(at+1)]
            assert data["volume"]["page"] == at
            assert [w["key"] for w in data["volume"]["rows"]] == ["book/"+b["id"] for b in expected]
            assert [{**b, "libraryOrder": i+1} for i, b in enumerate(expected)] == data["books"]
        assert page(admin, anchor="book/"+last)["volume"]["page"] == 138
        assert page(admin, order="added")["volume"]["rows"][0]["key"] == "book/"+last
        assert page(admin, query="ÉCOLE")["volume"]["total"] == 2
        assert page(admin, query="晚风")["books"][0]["id"] == last
        assert page(admin, query="远方")["books"][0]["id"] == last
        assert page(other)["volume"]["total"] == 10001
        assert not page(admin, query="私人副本")["volume"]["total"]
        print("PASS work order, page bounds, private access and metadata search")
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_name("library_volumes_browser.cjs")).split("### Ran Playwright code")[0]
            assert "volumesOK" in output, output[:300]
            print(output[:300])
        assert page(admin, order="read")["volume"]["rows"][0]["key"] == "book/"+last
        assert page(admin, reading=1)["volume"]["total"] == 1
        state = admin.call(ROUTE+"?page=0")
        change(admin, ROUTE, state, op="hide", hidden=True, files=[
            dict(kind="books", id=key) for key in [books[1][0], books[72][0], last]])
        assert not page(admin, query="晚风", anchor="book/"+last)["books"]
        assert page(admin, 138)["volume"]["total"] == 9997
        assert page(other, query="晚风")["books"][0]["id"] == last
        print("PASS read order, hidden files and second account")
    add_comics(root)
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        # A second series shares the same files. Neither title nor file ID alone
        # can identify the work selected for this page.
        db.executemany("INSERT INTO locations VALUES(?,?)", [
            (f"其他/云海/第{i}话.cbz", f"issue{i}") for i in range(1, 5)])
    with serve(root, host) as (guest, _):
        admin.base = other.base = guest.base
        data = page(admin, query="合成藏书 000003")
        assert data["volume"]["total"] == 2
        assert any(w.get("duplicate") for w in data["volume"]["rows"])
        assert len(data["series"]) == 1 and len(data["series"][0]["chapters"]) == 18
        assert "columns" in data and len(data["books"]) == 19
        picked = page(admin, query="合成藏书 000003 第１２话")["volume"]["rows"]
        assert picked == [dict(key="series/故事/合成藏书 000003", subset=[11])], picked
        assert page(admin, query="3话", kind="comic")["volume"]["total"] == 2
        assert page(admin, kind="text", query="云海")["volume"]["available"] == 1
        assert page(admin, kind="comic", query="no match")["volume"]["kept"] == 3
        assert page(admin, kind="comic")["volume"]["total"] == 3
        data = page(admin, query="故事", kind="text")
        assert len(data["books"]) == 12
        assert [w["key"] for w in data["volume"]["rows"]] == ["book/new"+str(i) for i in range(12)]
        state = admin.call(ROUTE+"?page=0")
        change(admin, ROUTE, state, op="hide", hidden=True, files=[dict(kind="books", id="issue3")])
        assert not page(admin, query="3话", kind="comic")["volume"]["rows"]
        assert page(other, query="3话", kind="comic")["volume"]["total"] == 2
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_name("library_series_browser.cjs")).split("### Ran Playwright code")[0]
            assert "seriesOK" in output, output[:300]
            print(output[:300])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--host", type=Path)
    group.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), windows_host if args.host else docker_host, args.host or args.image)
