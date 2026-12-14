"""Exercise a standalone shelf on a packaged server with no audio or video history."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


def prepare(root):
    books = root / "books"
    books.mkdir()
    for n in range(25):
        name = "待入架" if n == 24 else f"旅途手记 {n:02}"
        (books / (name + ".txt")).write_text(
            "第一章 " + name + "\n" + "河畔传来悠扬的笛声。\n" * 100, encoding="utf-8")


def seed(guest, code, login):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    assert not client.call("/books/scan", "POST")["failed"]
    books = {book["title"]: "/books/" + book["id"] for book in client.call("/books")}
    for title in sorted(books):
        if title != "待入架":
            client.call(books[title]+"/shelf", "PUT", dict(on=True), 204)
    client.call(books["旅途手记 23"]+"/progress", "PUT", dict(page=0, revision=0, offset=10))
    return client, books


def exercise(root, host):
    prepare(root)
    login = dict(name="馆员", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        admin, books = seed(guest, code, login)
        admin.call("/users", "POST", dict(login, name="家人"))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("personal_shelf_browser.cjs"))
            assert "shelfDeskOK" in result.split("### Ran Playwright code")[0]
        state = admin.call("/books")
        assert len(state) == 25 and all(b["onShelf"] for b in state)
        assert admin.call(books["旅途手记 23"])["offset"] == 10
        read = [b for b in state if b["page"] is not None]
        assert len(read) == 2 and all(b["shelf"]["progress"] > 0 for b in read)
        print("PASS standalone shelf, return position, search, status, picker, entry with no history and isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
