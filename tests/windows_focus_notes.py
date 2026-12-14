"""Read original scalar positions back from a temporary library after offline edits."""
from pathlib import Path
import argparse
import secrets
import tempfile

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(15))
    with windows_host(root, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("focus_notes_browser.cjs"))
            assert "focusNotesOK" in result.split("### Ran Playwright code")[0]
    with windows_host(root, host) as (guest, _):
        client.base = guest.base
        text = client.call(path + "/pages/0")["text"]
        notes = client.call("/me/annotations?book=" + path.split("/")[-1])["items"]
        assert len(notes) == 2
        for note in notes:
            assert note["quote"] == text[note["offset"]:note["endOffset"]]
            assert set(note["tags"]) == {"夜航", "灯光"}
            assert note["anchor"] == "matched"
        by_body = {n["note"]: n for n in notes}
        online = by_body["看见了月亮"]
        assert online["color"] == "blue" and online["offset"] == text.index("第2行，灯影🌙")
        local = by_body["离线水面"]
        phrase = "晚风拂过水面"
        expected = text.index(phrase, text.index(phrase, text.index(phrase) + 1) + 1)
        assert local["color"] == "pink" and local["offset"] == expected
        saved = client.call(path)
        assert (saved["page"], saved["offset"]) == (0, expected)
        print("PASS focus selection, highlight editing, duplicate prevention, exact jump, offline sync and restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
