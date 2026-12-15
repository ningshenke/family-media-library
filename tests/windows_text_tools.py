"""Check the reader's tools, selection and sync using a disposable Windows library."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(directory, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(directory, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("text_tools_browser.cjs"))
            assert "trayOK" in result.split("### Ran Playwright code")[0]
        key = path.split("/")[-1]
        text = client.call(path + "/pages/0")["text"]
        items = client.call("/me/annotations?book=" + key)["items"]
        assert len(items) == 2
        assert {i["note"] for i in items} == {"船上的灯", "离线记下的灯"}
        for item in items:
            assert item["page"] == 0 and item["quote"] == text[item["offset"]:item["endOffset"]]
        marks = client.call("/me/bookmarks?book=" + key)["items"]
        assert [m["offset"] for m in marks] == [text.index("第3行"), text.index("第1行")]
        print("PASS dock, sheet, focus, search, speech controls, scalar offsets, notes and bookmark")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), args.host)
