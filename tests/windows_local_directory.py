"""Use a disposable library with server marks and a non-contiguous offline collection."""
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
    group = prepare(root, 52, with_directory=True)
    (group / "第025话.pdf").write_bytes(pdf(.46, padding=5 * 1024 * 1024))
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not admin.call("/books/scan", "POST", timeout=60)["failed"]
        group, = admin.call("/comic-series")
        paths = ["/books/" + item["book"] for item in group["chapters"]]
        admin.call(paths[0] + "/metadata", "PATCH", dict(revision=0, changes={"description": "风从山间来"}))
        for i, mark in ((5, "finished"), (7, "reading")):
            admin.call(paths[i] + "/shelf", "PUT", dict(on=True), 204)
            admin.call(paths[i] + "/reading-status", "PUT", dict(mark=mark, revision=0))
        admin.call(paths[23] + "/progress", "PUT", dict(page=1, revision=0, imageY=3510))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("local_directory_browser.cjs"))
            assert "directoryOK" in result.split("### Ran Playwright code")[0]
        assert admin.call(paths[5])["shelf"]["mark"] == "reading"
        assert admin.call(paths[7])["shelf"]["mark"] == "reading"
        saved = admin.call(paths[23])
        assert (saved["revision"], saved["page"], saved["imageY"]) == (1, 1, 3510)
        for i in (0, 1, 5, 7, 49, 50, 51, 52):
            assert admin.call(paths[i])["revision"] == 0
        print("PASS verified offline gallery, partial/damaged files, range PDF, missing issues, PDF jacket, reverse order, offline marks, sync and unchanged progress")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
