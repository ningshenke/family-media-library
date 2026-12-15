"""Exercise offline book cards and verify the server position after a partial download."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_novel_navigation import prepare


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        name = "远方的群山和灯塔下那条开满野花的小路.txt"
        data = "第一章　出门\n" + "　　云在山间飘动。\n" * 120
        other = client.call("/books?" + urlencode({"name": name}), "POST", data.encode())["id"]
        client.call("/books/" + other + "/shelf", "PUT", dict(on=True), 204)
        initial = client.call(path)
        client.call(path + "/bookmarks", "POST", dict(page=162, offset=0))
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("downloaded_books_browser.cjs"))
            assert "bookCardsOK" in report.split("### Ran Playwright code")[0]
        saved = client.call(path)
        assert saved["page"] == 3 and saved["offset"] == 0
        assert saved["revision"] == initial["revision"] + 1
        marks = client.call("/me/bookmarks")["items"]
        assert sorted((m["page"],m["offset"]) for m in marks) == [(2,0),(162,0)]
        print("PASS offline covers, partial preview, sync filters, book progress and server revision")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), args.host)
