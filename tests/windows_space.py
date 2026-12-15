"""Check device cleanup with staged ranges, real interrupted audio and a second tab."""
import argparse
from pathlib import Path
import secrets
import tempfile

from audio_uploads import sample
from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_novel_navigation import prepare


def exercise(root, host):
    song = root / "music/港湾/潮声.wav"
    song.parent.mkdir(parents=True)
    original = sample(184)
    song.write_bytes(original)
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        client.call("/music/scan", "POST")
        book = client.call(path)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("space_browser.cjs"))
            assert "cleanupOK" in result.split("### Ran Playwright code")[0], result.split("```")[-1][-600:]
        after = client.call(path)
        assert book["revision"] == after["revision"] and book["toc"] == after["toc"]
        assert song.read_bytes() == original
        print("PASS removed partial generations only, preserved the finished copy and server originals")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
