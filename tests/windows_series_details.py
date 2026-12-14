"""A shared comic file must open the requested set without crossing account boundaries."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, host):
    folder = prepare(root, 34)
    other = folder.with_name("上卷")
    other.mkdir()
    for n in (21, 22):
        source = folder / f"第{n:03}话.cbz"
        (other / source.name).write_bytes(source.read_bytes())
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=60)["failed"]
        a, b = sorted(client.call("/comic-series"), key=lambda g: len(g["chapters"]))
        assert a["folder"] == "上卷" and b["folder"] == "云海行舟"
        assert a["chapters"][1]["book"] == b["chapters"][22]["book"]
        route = "/books/" + b["chapters"][22]["book"]
        client.call(route + "/progress", "PUT", dict(page=1, revision=0, imageY=4100))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("series_details_browser.cjs"))
            assert "detailsOK" in result.split("### Ran Playwright code")[0]
        saved = client.call(route)
        assert (saved["page"], saved["imageY"], saved["revision"]) == (1, 4100, 1)
        print("PASS shared file, exact group, ten issues over range boundary, PDF, skipped copies and saved position")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args().host)
