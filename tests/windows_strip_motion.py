"""Hands-free scrolling against the packaged server using only fixture books."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_strip import landscape


def prepare(root):
    folder = root / "books" / "群山路"
    folder.mkdir(parents=True)
    for index, name in enumerate(["第001话", "第002话", "第004话", "第005话", "第005话 修订"]):
        with ZipFile(folder / (name + ".cbz"), "w") as cbz:
            for page in range(5 if not index else 1):
                cbz.writestr(str(page) + ".png", landscape(index*5 + page))
            cbz.comment = name.encode("utf8")


def seed(guest, code, login):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    assert not client.call("/books/scan", "POST", timeout=60)["failed"]
    series, = client.call("/comic-series")
    assert [c["number"] for c in series["chapters"]] == [1, 2, 4, 5, 5]
    paths = ["/books/" + c["book"] for c in series["chapters"]]
    client.call(paths[0]+"/progress", "PUT", dict(revision=0, page=0, imageY=200))
    return client, paths


def exercise(root, host):
    prepare(root)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client, paths = seed(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("strip_motion_browser.cjs"))
            assert "motionOK" in result.split("### Ran Playwright code")[0]
        saved = [client.call(path) for path in paths]
        assert all(row["revision"] == 0 for row in saved[3:])
        assert saved[2]["imageY"] == 7800 and saved[1]["imageY"] > 1000
        assert saved[0]["page"] == 4 and abs(saved[0]["imageY"] - 1200) < 125
        print("PASS pacing, timer, periodic saves, reconnect, resume, no silent gap/duplicate crossing or conflict loss")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
