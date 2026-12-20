"""Check offline reading and removal in two real browser tabs."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, host):
    books = root / "books"
    books.mkdir()
    original = ("第一章 远行\n" + "轻舟随水过，朝日照江岸。\n" * 2600).encode("utf8")
    (books / "江岸.txt").write_bytes(original)
    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        user = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        user.call("/books/scan", "POST")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "guardOK" in result.split("### Ran Playwright code")[0], result[:300]
        assert (books / "江岸.txt").read_bytes() == original
        print("PASS stale selection, concurrent reading, replace, retry and release")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args().host)
