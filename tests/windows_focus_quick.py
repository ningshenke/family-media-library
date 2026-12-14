"""Exercise focused text controls online and offline against the Windows service."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def sample(guest, code, login):
    client, path = prepare(guest, code, login)
    offset = client.call(path + "/pages/0")["text"].index("第27行")
    client.call(path + "/progress", "PUT", dict(page=0, offset=offset, revision=0))
    return client, path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        login = dict(name="馆员", password=secrets.token_hex(14))
        with windows_host(root, args.host, setup=True) as (guest, code):
            sample(guest, code, login)
            with browser_session(guest.base, root, login["password"]) as run:
                result = run(Path(__file__).with_name("focus_quick_browser.cjs"))
                assert "quickOK" in result.split("### Ran Playwright code")[0]
            print("PASS focused toolbar, font drag, paragraph anchors and offline light paper")
