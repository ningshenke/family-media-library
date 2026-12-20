"""Verify interrupted single-book downloads with publication assets and a PDF original."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from comic_series import pdf
from notebook import Client
from publication_navigation import sample
from windows_comic_upgrade import windows_host


def exercise(root, host):
    folder = root / "books"
    folder.mkdir()
    (folder / "绘本.pdf").write_bytes(pdf(.35, padding=650000))
    title, content = sample()
    (folder / (title+".epub")).write_bytes(content)
    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        user = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not user.call("/books/scan", "POST", timeout=60)["failed"]
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "formatsOK" in result.split("### Ran Playwright code")[0], result[:330]
        print("PASS PDF and EPUB: stop after first asset, resume same job without re-fetching it")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args().host)
