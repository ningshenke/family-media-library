"""Verify that annotating a continuation never advances the reading position."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_screen_pages import sample


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client, path = sample(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("continuation_notes_browser.cjs"))
            assert "notesOK" in result.split("### Ran Playwright code")[0]
        book = path.split("/")[-1]
        notes = client.call("/me/annotations?book=" + book)["items"]
        assert len(notes) == 2
        for note in notes:
            text = client.call(path + "/pages/" + str(note["page"]))["text"]
            assert note["quote"] == text[note["offset"]:note["endOffset"]]
            assert note["anchor"] == "matched"
        assert {(n["page"], n["offset"], n["note"]) for n in notes} == {
            (1, 8, "下半屏"), (3, 16, "离线标记"),
        }
        points = client.call("/me/bookmarks?book=" + book)["items"]
        assert {(p["page"], p["offset"]) for p in points} == {(1, 8), (3, 16)}
        saved = client.call(path)
        assert (saved["page"], saved["offset"]) == (0, 0)
        print("PASS exact continuation annotations, bookmarks, no progress write and offline sync")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
