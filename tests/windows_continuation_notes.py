"""Verify that annotating a continuation never advances the reading position."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook_restore import apply, choice, preview
from windows_comic_upgrade import windows_host
from windows_screen_pages import sample


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client, path = sample(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("continuation_notes_browser.cjs"))
            assert "notesOK" in result.split("### Ran Playwright code")[0]
    with windows_host(root, host) as (guest, _):
        client.base = guest.base
        book = path.split("/")[-1]
        notes = client.call("/me/annotations?book=" + book)["items"]
        assert len(notes) == 4
        for note in notes:
            assert note["anchor"] == "matched"
            assert len(note["quote"]) == note["endOffset"] - note["offset"]
            parts = note.get("parts", [note])
            assert note["quote"] == "".join(part["quote"] for part in parts)
            for part in parts:
                page = str(part["page"])
                text = client.call(path + "/pages/" + page)["text"]
                assert part["quote"] == text[part["offset"]:part["endOffset"]]
                found = client.call("/me/annotations?book=" + book + "&page=" + page)["items"]
                assert found.count(note) == 1
        assert {(n["page"], n["offset"], n["note"]) for n in notes} == {
            (1, 8, "下半屏"), (3, 16, "离线标记"),
            (1, 496, "三页同步"), (0, 4, "跨页离线编辑"),
        }
        points = client.call("/me/bookmarks?book=" + book)["items"]
        assert {(p["page"], p["offset"]) for p in points} == {(1, 8), (3, 16)}
        saved = client.call(path)
        assert (saved["page"], saved["offset"]) == (0, 0)
        print("PASS single and multiple fragments, no progress write, offline edits, reconnect and restart")
        cross = next(n for n in notes if n["page"] == 1 and n["offset"] == 496)
        assert [p["page"] for p in cross["parts"]] == [1, 2, 3]
        assert cross["quote"] == "062春风渡口🌙000"
        # Retrying the same create resolves the original ID. A fabricated tail,
        # a skipped page or an unmarked out-of-page request must be rejected.
        assert client.call(path + "/annotations", "POST", cross)["id"] == cross["id"]
        for invalid in [dict(parts=cross["parts"][::2]), dict(parts=None),
                        dict(quote=cross["quote"][:-1] + "假")]:
            client.call(path + "/annotations", "POST", cross | invalid, status=409)
        query = "/me/notebook/export?book=" + book
        archive = client.call(query)
        assert len(archive["items"]) == 4
        exported = next(n for n in archive["items"] if n["id"] == cross["id"])
        assert exported["parts"] == cross["parts"] and exported["anchor"] == "matched"
        archive.update(items=[exported], bookmarks=[])
        remote = "/me/annotations/" + str(cross["id"])
        client.call(remote + "?revision=1", "DELETE", status=409)
        client.call(remote + "?revision=" + str(cross["revision"]), "DELETE", status=204)
        assert not client.call("/me/annotations?book=" + book + "&page=2")["items"]
        choices = preview(client, archive)
        assert apply(client, archive, [choice(choices, 0)])["saved"] == 1
        restored = client.call("/me/annotations?book=" + book + "&page=2")["items"]
        assert len(restored) == 1 and restored[0]["parts"] == cross["parts"]
        print("PASS duplicate, forged range, revision, delete, notebook export and restore")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("spanning_jump_browser.cjs"))
            assert "spanJumpOK" in result.split("### Ran Playwright code")[0]
        assert (client.call(path)["page"], client.call(path)["offset"]) == (1, 496)
        assert not client.call("/me/annotations?book=" + book + "&page=2")["items"]
        print("PASS second browser opens middle fragment, jumps to first scalar and removes entire note")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
