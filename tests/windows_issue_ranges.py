"""Verify the same issue across home, gallery, multi-select and a cold partial download."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, host):
    prepare(root, count=136)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not admin.call("/books/scan", "POST", timeout=90)["failed"]
        group, = admin.call("/comic-series")
        issues = {c["number"]: "/books/"+c["book"] for c in group["chapters"]}
        admin.call(issues[38]+"/progress", "PUT", dict(page=1, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("issue_ranges_browser.cjs"))
            assert "stableRanges" in result.split("### Ran Playwright code")[0]
        assert admin.call(issues[38])["page"] == 1
        assert all(admin.call(issues[i])["revision"] == 0 for i in (1, 25, 48, 49))
        assert not any(b["onShelf"] for b in admin.call("/books"))
        print("PASS 136 issues, matching groups, partial download, cold offline page and retained progress")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
