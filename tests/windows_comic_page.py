"""Check the shared comic page layout on an isolated packaged Windows service."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from comic_series import pdf
from windows_comic_upgrade import windows_host
from windows_offline_strip import landscape
from windows_text_reading import prepare


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        client, _ = prepare(guest, code, login)
        group = root / "books" / "溪山游记"
        group.mkdir()
        with ZipFile(group / "第001话.cbz", "w") as package:
            for index in range(4):
                package.writestr(f"{index}.png", landscape(index))
        (group / "第002话.pdf").write_bytes(pdf(.25))
        (root / "books" / "单行本.pdf").write_bytes(pdf(.54))
        assert not client.call("/books/scan", "POST")["failed"]
        first, second = client.call("/comic-series")[0]["chapters"]
        path = lambda item: "/books/" + item["book"]
        client.call(path(first)+"/progress", "PUT", dict(page=1, offset=0, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            assert "wholePage" in run(Path(__file__).with_name("comic_page_browser.cjs"))
        assert client.call(path(first))["page"] == 1
        assert client.call(path(second))["page"] == 1
        print("PASS whole pages, direction, tools, focus, rotation, pan, page jumps and ordinary readers")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), parser.parse_args().host)
