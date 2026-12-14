"""Check active text gestures, position and EPUB interaction against a disposable Windows host."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from reading_gestures import publication
from windows_comic_upgrade import windows_host
from windows_novel_navigation import prepare


def focused_text(root, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("focus_turns_browser.cjs"))
            assert "focusOK" in result.split("### Ran Playwright code")[0]
            saved = client.call(path)
            assert saved["page"] == 162 and saved["offset"] > 0
            client.call(path + "/progress", "PUT", dict(page=70, offset=4, revision=saved["revision"]))
            result = run(Path(__file__).with_name("focus_conflict_browser.cjs"))
            assert "conflictOK" in result.split("### Ran Playwright code")[0]
        remote = client.call(path)
        assert (remote["page"], remote["offset"]) == (70, 4)
        print("PASS text taps, focus, selection, offline preferences, silent reconnect and conflicting positions")


def existing_gestures(root, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        text = "\n".join(f"第{i}行，河面映出微光，轮船正要离岸。" for i in range(260))
        for name, data in (("渡口.txt", text.encode()), ("海港.epub", publication()), ("潮汐画册.epub", publication(True))):
            book = client.call("/books?" + urlencode(dict(name=name)), "POST", data)["id"]
            client.call("/books/" + book + "/shelf", "PUT", dict(on=True), 204)
        with browser_session(guest.base, root, login["password"]) as run:
            run(Path(__file__).with_name("reading_gestures_browser.cjs"))
            run(Path(__file__).with_name("reading_gestures_download.cjs"))
        print("PASS text and publication swipes, Back, EPUB footnote, fixed sheets and offline EPUB")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    args = parser.parse_args()
    for scenario in (focused_text, existing_gestures):
        with tempfile.TemporaryDirectory() as temp:
            scenario(Path(temp), args.host)
