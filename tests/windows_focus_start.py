"""Check the same member's focus preference in online and offline readers."""
import argparse
from pathlib import Path
import secrets
import tempfile

from windows_focus_quick import browser_session, sample, windows_host
from notebook import Client


def exercise(root, host):
    account = dict(name="馆员", password=secrets.token_hex(14))
    second = dict(account, name="读者")
    with windows_host(root, host, setup=True) as (guest, code):
        client, path = sample(guest, code, account)
        client.call("/users", "POST", second)
        other = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])
        other.call(path + "/shelf", "PUT", dict(on=True), 204)
        other.call(path + "/progress", "PUT", dict(page=0, offset=0, revision=0))
        original = client.call(path)
        with browser_session(guest.base, root, account["password"]) as run:
            result = run(Path(__file__).with_name("focus_start_browser.cjs"))
            assert "focusStartOK" in result.split("### Ran Playwright code")[0]
        assert other.call(path)["revision"] == 1
        saved = client.call(path)
        assert saved["offset"] == original["offset"] and saved["page"] == original["page"]
        print("PASS direct resume, focus search, preview gestures, cross-member isolation and offline re-open")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
