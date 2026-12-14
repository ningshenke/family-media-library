"""Exercise in-progress filtering and stale mode switches on the packaged server."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_books import prepare, seed
from windows_comic_upgrade import windows_host


def exercise(root, host):
    prepare(root, count=136)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        admin, ids, group, _ = seed(root, guest, code, login, count=136)
        path = lambda i: "/books/" + group[i]["book"]
        member = dict(name="家人", password=secrets.token_hex(14))
        admin.call("/users", "POST", member)
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("library_reading_browser.cjs"))
            assert "readingOK" in report.split("### Ran Playwright code")[0]
        assert admin.call(path(5))["imageY"] == 6400
        assert admin.call(path(7))["imageY"] == 3300
        assert admin.call(path(8))["revision"] == admin.call(path(136))["revision"] == 0

        assert {b["id"] for b in admin.call("/books") if b["onShelf"]} == {
            ids["晚山集"], *(group[i]["book"] for i in (4, 5, 6))}
        with browser_session(guest.base, root, member["password"]) as run:
            report = run(Path(__file__).with_name("reading_member_browser.cjs"))
            assert "isolatedOK" in report.split("### Ran Playwright code")[0]
        print("PASS alternate mode, concurrent progress, full directory, filtered selection and no unwanted edits")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args().host)
