"""Exercise private bookmarks in a downloaded book and an independent online session."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(directory, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(directory, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        text = client.call(path + "/pages/0")["text"]
        item = lambda line: dict(page=0, offset=text.index(f"第{line}行"))
        save = lambda line: client.call(path + "/bookmarks", "POST", item(line))["id"]
        client.call(path + "/bookmarks", "POST", dict(item(8), expectedQuote="其他内容"), 409)
        assert not client.call("/me/bookmarks")["items"]
        save(8)
        old = save(12)
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("offline_bookmarks_browser.cjs"))
            assert "offlineEditsOK" in result.split("### Ran Playwright code")[0]
            assert len(client.call("/me/bookmarks")["items"]) == 2
            client.call(f"/me/bookmarks/{old}", "DELETE", status=204)
            new = save(12)
            assert new != old
            result = run(Path(__file__).with_name("bookmark_reconnect_browser.cjs"))
            assert "recoveredMarksOK" in result.split("### Ran Playwright code")[0]
        # Move away from the new bookmark before checking an independent browser.
        current = client.call(path)
        client.call(path + "/progress", "PUT", dict(page=0, offset=0, revision=current["revision"]))
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("bookmark_second_device_browser.cjs"))
            assert "secondDeviceOK" in result.split("### Ran Playwright code")[0]
        assert client.call(path)["offset"] == item(14)["offset"]
        marks = client.call("/me/bookmarks")["items"]
        assert len(marks) == 2 and marks[1]["id"] == new
        assert marks[0]["offset"] == item(14)["offset"]
        for mark in marks:
            assert mark["quote"] == text[mark["offset"]:mark["offset"] + 40]
        member = dict(name="读者", password=secrets.token_hex(12))
        client.call("/users", "POST", member)
        other = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        assert not other.call("/me/bookmarks")["items"]
        other.call(f"/me/bookmarks/{new}", "DELETE", status=204)
        assert client.call("/me/bookmarks")["items"] == marks
        print("PASS offline preview, add, jump, removal, cold reload, lost response, new ID, second browser, account isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
