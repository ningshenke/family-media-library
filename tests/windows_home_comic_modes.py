"""Verify the single-series home options across simultaneous clients and reader modes."""
import argparse
from pathlib import Path
import secrets
import shutil
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, host):
    prepare(root, 12)
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=90)["failed"]
        chapters = client.call("/comic-series")[0]["chapters"]
        path = "/books/" + chapters[6]["book"]
        client.call(path + "/progress", "PUT", dict(page=0, imageY=2300, revision=0))
        script = Path(__file__).with_name("home_comic_modes.cjs")
        with browser_session(guest.base, root, login["password"]) as run:
            assert "optionsOpen" in run(script).split("### Ran Playwright code")[0]
            assert client.call(path)["revision"] == 1
            client.call(path + "/progress", "PUT", dict(page=1, imageY=4700, revision=1))
            assert "comicModeOK" in run(script).split("### Ran Playwright code")[0]
        current = client.call(path)
        assert current["page"] == 1 and current.get("imageY") is None
        assert all(b["page"] is None for b in client.call("/books") if b["id"] != chapters[6]["book"])
        print("PASS rejected stale options, resumed the newer page, round trip to continuous mode and back")


def aliases(root, host):
    folder = prepare(root, 12)
    shutil.copyfile(folder / "第006话.cbz", folder / "第010话.cbz")
    login = dict(name="馆员", password=secrets.token_hex(15))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=90)["failed"]
        chapters = client.call("/comic-series")[0]["chapters"]
        assert chapters[6]["book"] == chapters[10]["book"]
        path = lambda i: "/books/" + chapters[i]["book"]
        for i in (1, 6):
            client.call(path(i) + "/progress", "PUT", dict(page=1, revision=0))
        script = Path(__file__).with_name("home_shared_issues.cjs")
        with browser_session(guest.base, root, login["password"]) as run:
            assert "sharedOK" in run(script).split("### Ran Playwright code")[0]
        assert client.call(path(6))["page"] == 1
        assert client.call(path(7))["revision"] == 0 and client.call(path(11))["revision"] > 0
        other = folder.parent / "另一部漫画"
        other.mkdir()
        for name in ("第006话.cbz", "第008话.cbz"):
            shutil.copyfile(folder / name, other / name)
        assert not client.call("/books/scan", "POST", timeout=90)["failed"]
        assert len(client.call("/comic-series")) == 2
        client.call(path(6) + "/progress", "PUT", dict(page=2, revision=client.call(path(6))["revision"]))
        with browser_session(guest.base, root, login["password"]) as run:
            assert "foldersOK" in run(script).split("### Ran Playwright code")[0]
        print("PASS shared ID, two choices, shared page, correct next issue, one history entry and separate folders")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    host = parser.parse_args().host
    for scenario in (aliases, exercise):
        with tempfile.TemporaryDirectory() as root:
            scenario(Path(root), host)
