"""Validate personal comic artwork with a disposable Windows service and real browser storage."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, host):
    prepare(root, count=5, with_directory=True)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", dict(login, name="读者"))
        assert not client.call("/books/scan", "POST", timeout=60)["failed"]
        path = "/comic-series?offline=1&gallery=1"
        guest.call(path, status=401)
        for query in ("", "?offline=1", "?gallery=1"):
            group, = client.call("/comic-series" + query)
            assert "artwork" not in group
        group, = client.call(path)
        ids = [c["book"] for c in group["chapters"]]
        assert group["artwork"]["book"] == ids[0]
        client.call("/me/comic-jacket", "PUT", dict(group["jacket"], folder=group["folder"], book=ids[2]))
        assert client.call(path)[0]["artwork"]["book"] == ids[2]
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("offline_jackets_browser.cjs"))
            summary = result.split("### Ran Playwright code")[0]
            assert "offlineJacketsOK" in summary, summary[:600]
        saved = [client.call("/books/" + book) for book in ids]
        assert saved[4]["page"] == 1 and saved[4]["revision"] > 0
        assert all(data["revision"] == 0 for i, data in enumerate(saved) if i != 4)
        print("PASS offline personal jacket, PDF/CBZ/directory, cold reload, integrity, stale response, reset, cleanup and isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
