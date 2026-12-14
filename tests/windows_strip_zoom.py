"""Check touch and desktop strip reading on disposable mixed-format books."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare
from windows_offline_strip import landscape


def exercise(root, host):
    group = prepare(root, count=4, with_directory=True)
    with ZipFile(group / "第001话.cbz", "w") as cbz:
        for i in range(3):
            cbz.writestr(f"{i}.png", landscape(i+1))
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=60)["failed"]
        paths = ["/books/" + c["book"] for c in client.call("/comic-series")[0]["chapters"]]
        client.call(paths[1]+"/progress", "PUT", dict(page=0, offset=0, revision=0, imageY=2200))
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("strip_zoom_browser.cjs"))
            assert "zoomOK" in report.split("### Ran Playwright code")[0]
        saved = [client.call(path) for path in paths]
        assert saved[2]["page"] == 0 and abs(saved[2]["imageY"]-2000) < 35
        assert saved[3]["revision"] == 1 and saved[3]["page"] == 0 and saved[3]["imageY"] == 0
        assert saved[0]["revision"] == saved[4]["revision"] == 0
        print("PASS mixed format touch zoom, pan, resume, remote change, rotation, PDF repaint and keyboard")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
