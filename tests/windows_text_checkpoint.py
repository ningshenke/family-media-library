"""Exercise text progress, cross-screen layout and stale downloads on an isolated host."""
import argparse
from pathlib import Path
import secrets
import tempfile

from windows_text_reading import browser_session, prepare, windows_host


def exercise(directory, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(directory, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("text_checkpoint_browser.cjs"))
            evidence = result.split("### Ran Playwright code")[0]
            assert "protectedResume" in evidence, evidence
            print(evidence)
        book = client.call(path)
        assert (book["page"], book["offset"]) == (0, 36)
        print("PASS fast Back, resize, reload, continuous and slow saves, offline restart, sync and stale scroll")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
