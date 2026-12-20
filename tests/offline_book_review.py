"""A pending single book follows its owner's hidden tags and folders."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, host):
    folder = root / "books"
    folder.mkdir()
    for i, name in enumerate(["江岸", "长风", "潮汐"]):
        (folder / (name+".txt")).write_text("第一章 远行\n"+(name+"向晚，轻舟随水过。\n")*(80000 if i == 0 else 200),
                                            encoding="utf8")
    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        user = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not user.call("/books/scan", "POST", timeout=60)["failed"]
        data = user.call(ROUTE)
        row = {f["title"]: dict(kind="books", id=f["id"]) for f in data["files"]}
        data = change(user, ROUTE, data, op="create", category="tag", name="远行", files=[row["江岸"]])
        change(user, ROUTE, data, op="create", category="folder", name="船上", files=[row["长风"]])
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "singleHoldOK" in result.split("### Ran Playwright code")[0], result[:330]
        print("PASS single book, hidden selection, hidden tag in flight, offline restart and verified prefix")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args().host)
