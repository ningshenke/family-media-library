"""Open both book spaces with a packaged server and disposable member histories."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare as comic
from windows_personal_shelf import prepare


def exercise(root, host):
    prepare(root)
    comic(root, 5)
    login = dict(name="馆员", password=secrets.token_hex(13))
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", dict(login, name="家人"))
        assert not admin.call("/books/scan", "POST")["failed"]
        paths = {b["title"]: "/books/"+b["id"] for b in admin.call("/books")}
        admin.call(paths["旅途手记 23"]+"/shelf", "PUT", dict(on=True), 204)
        admin.call(paths["旅途手记 23"]+"/progress", "PUT", dict(page=0, revision=0, offset=10))
        group, = admin.call("/comic-series")
        issue = group["chapters"][3]
        assert issue["number"] == 3
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("book_spaces_browser.cjs"))
            assert "spacesOK" in result.split("### Ran Playwright code")[0]
        state = admin.call("/books")
        assert {b["id"] for b in state if b["onShelf"]} == {
            paths[name].split("/")[-1] for name in ("旅途手记 23", "待入架")
        } | {issue["book"]}
        assert admin.call(paths["旅途手记 23"])["offset"] == 10
        assert admin.call(paths["待入架"])["revision"] == 0
        assert admin.call("/books/"+issue["book"])["revision"] == 0
        print("PASS personal and shared search, cover actions, single issue, position, navigation and isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
