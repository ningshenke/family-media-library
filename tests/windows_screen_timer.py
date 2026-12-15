"""Exercise shared screen timing on a disposable Windows library."""
import argparse
import secrets
import tempfile
from pathlib import Path

from windows_text_reading import browser_session, prepare, windows_host


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(15))
    with windows_host(root, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        client.call(path+"/progress", "PUT", dict(page=0, offset=0, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("screen_timer_browser.cjs"))
            assert "timerOK" in report.split("### Ran Playwright code")[0]
        saved = client.call(path)
        assert saved["page"] == 1 and saved["offset"] > 0
        print("PASS timed screens, delayed page cancellation, chapter label, offline turn and stop")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
