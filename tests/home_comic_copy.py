"""Read a long comic from Home through the browser's actual offline cache."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from comic_series import docker_host
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, serve, host):
    prepare(root, 136)
    (root / "books" / "新书.txt").write_text("第一章\n山间夜雨。" * 30, encoding="utf8")
    login = dict(name="sample", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=90)["failed"]
        group, = client.call("/comic-series")
        path = "/books/" + next(c["book"] for c in group["chapters"] if c["number"] == 38)
        client.call(path+"/progress", "PUT", dict(page=1, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            out = run(Path(__file__).with_name("home_comic_copy_browser.cjs")).split("### Ran Playwright code")[0]
            assert "homeCopyOK" in out, out[:350]
            print(out[:350])
        assert client.call(path)["page"] == 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--host", type=Path)
    group.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), windows_host if args.host else docker_host, args.host or args.image)
