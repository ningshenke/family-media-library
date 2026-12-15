"""Exercise incomplete downloads and nonconsecutive files in an isolated household."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from comic_series import pdf
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_strip import landscape


def exercise(root, host):
    folder = root / "books" / "云海行舟"
    folder.mkdir(parents=True)
    for n in [1, 2, 3, 5, 6, 7]:
        with ZipFile(folder / f"第{n:03}话.cbz", "w") as archive:
            for page in range(3):
                archive.writestr(f"{page}.png", landscape(n*3+page))
    (folder / "第006话 别版.pdf").write_bytes(pdf(.32))
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=60)["failed"]
        group, = client.call("/comic-series")
        assert [c["number"] for c in group["chapters"]] == [1, 2, 3, 5, 6, 6, 7]
        paths = ["/books/" + c["book"] for c in group["chapters"]]
        client.call(paths[0]+"/progress", "PUT", dict(page=1, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("offline_reach_browser.cjs"))
            assert "offlineReachOK" in result.split("### Ran Playwright code")[0]
        for i in [1, 4, 5, 6]:
            assert client.call(paths[i])["revision"] == 0
        assert client.call(paths[0])["revision"] == 1
        print("PASS offline reach, one-issue repair, stale download, gaps, duplicate copies and manual selection")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
