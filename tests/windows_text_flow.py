"""Exercise scroll continuation, including a damaged local page in a temporary profile."""
import argparse
from pathlib import Path
import re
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
            result = run(Path(__file__).with_name("text_flow_browser.cjs"))
            offset = int(re.search(r"flowOK/(\d+)", result.split("### Ran Playwright code")[0])[1])
    with windows_host(directory, host) as (guest, _):
        client.base = guest.base
        saved = client.call(path)
        assert (saved["page"], saved["offset"]) == (1, offset)
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("text_flow_boundaries.cjs"))
            assert "boundariesOK" in result.split("### Ran Playwright code")[0]
        print("PASS full book end, chapter handoff and single-page download boundary")
    print("PASS bidirectional preview, retry, reversal during load, inertia, offline return, sync and server restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
