"""Validate a grouped offline shelf against a real partial copy and duplicate numbers."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from comic_series import pdf
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, host):
    folder = prepare(root, 18)
    (folder / "第006话 下篇.pdf").write_bytes(pdf(.73))
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not admin.call("/books/scan", "POST", timeout=60)["failed"]
        group, = admin.call("/comic-series")
        books = group["chapters"]
        assert len(books) == 20 and books[6]["number"] == books[7]["number"] == 6
        paths = ["/books/" + item["book"] for item in books]
        for i in range(1, len(paths)):
            if i == 6:
                continue
            admin.call(paths[i]+"/progress", "PUT", dict(page=2 if i==1 else 1, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("offline_history.cjs"))
            assert "offlineHistoryOK" in result.split("### Ran Playwright code")[0]
        for i in (1, 2, 7, 15, 19):
            saved = admin.call(paths[i])
            assert saved["page"] == (2 if i==1 else 1) and saved["revision"] == 1
        assert admin.call(paths[6])["revision"] == 0
        print("PASS partial range, second copy, lazy history, offline PDF, reconnect, range repair and positions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
