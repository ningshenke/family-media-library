"""Check one browser shared by two members against the packaged Windows host."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, host):
    password = secrets.token_hex(16)
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(
            name="馆员", password=password, code=code))["token"])
        admin.call("/users", "POST", dict(name="家人", password=password))
        with browser_session(guest.base, root, password) as run:
            result = run(Path(__file__).with_name("member_hub_browser.cjs"))
            assert "memberHubOK" in result.split("### Ran Playwright code")[0]
    print("PASS navigation, layout, profile, search return and per-user listening preference")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
