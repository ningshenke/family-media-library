"""Test the home shelf on a packaged Windows server with generated books."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_personal_shelf import prepare, seed
from windows_text_reading import prepare as single_book


def exercise(root, host, single):
    if not single:
        prepare(root)
    login = dict(name="馆员", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        if single:
            client, path = single_book(guest, code, login)
        else:
            client, _ = seed(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("shelf_preview_browser.cjs"))
            expected = "singleBookOK" if single else "shelfPreviewOK"
            assert expected in result.split("### Ran Playwright code")[0]
        if single:
            assert client.call(path)["revision"] == 1
            print("PASS single book, first read, resume from jacket and offline destination")
        else:
            assert len([b for b in client.call("/books") if b["page"] is not None]) == 3
            print("PASS preview menus, page and expanded shelf return, independent progress")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    args = parser.parse_args()
    for single in (False, True):
        with tempfile.TemporaryDirectory() as temp:
            exercise(Path(temp), args.host, single)
