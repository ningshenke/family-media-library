"""Check search, page-spanning matches, return and conflicts in both text readers."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from moved_books import pdf_sample
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(directory, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(directory, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        client.call(path + "/progress", "PUT", dict(page=2, offset=89, revision=0))
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("reader_search_browser.cjs"))
            assert "readerSearchOK" in result.split("### Ran Playwright code")[0]
        print("PASS search groups, hit navigation, rotation, cross-page excerpts, offline gaps and conflicts")


def exercise_reflow(directory, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(directory, host, setup=True) as (guest, code):
        client, _ = prepare(guest, code, login)
        book = client.call("/books?name=Daylight.pdf", "POST", pdf_sample())
        path = "/books/" + book["id"]
        client.call(path + "/shelf", "PUT", dict(on=True), 204)
        client.call(path + "/progress", "PUT", dict(page=0, offset=1, revision=0))
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("reflow_search_browser.cjs"))
            assert "reflowOK" in result.split("### Ran Playwright code")[0]
        print("PASS inline PDF reflow match, narrow controls and original mode")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    args = parser.parse_args()
    for scenario in (exercise, exercise_reflow):
        with tempfile.TemporaryDirectory() as temp:
            scenario(Path(temp), args.host)
