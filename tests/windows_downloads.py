"""Exercise device-local downloads with a packaged server, synthetic files and two accounts."""
import argparse
import hashlib
from pathlib import Path
import secrets
import tempfile

from audio_uploads import sample
from browser_session import browser_session
from notebook import Client
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_home import prepare


def contents(root):
    return {file: hashlib.sha256(file.read_bytes()).digest()
            for kind in ("books", "music", "videos", "audiobooks")
            for file in (root / kind).rglob("*") if file.is_file() and not file.name.startswith(".")}


def exercise(root, args):
    prepare(root, args.ffmpeg)
    (root / "music/港湾/潮声.wav").write_bytes(sample(184))
    (root / "books/山间小路.txt").write_text("第一章 风起\n" + "走过山间的小路。\n"*650, encoding="utf-8")
    originals = contents(root)
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", dict(login, name="读者"))
        for kind in ("books", "music", "audiobooks"):
            admin.call("/"+kind+"/scan", "POST")
        scan_video(admin)
        books = {b["title"]: b["id"] for b in admin.call("/books")}
        with browser_session(guest.base, root, login["password"]) as run:
            assert "localDownloads" in run(Path(__file__).with_name("downloads_browser.cjs"))
        assert {b["title"]: b["id"] for b in admin.call("/books")} == books
        assert admin.call("/books/"+books["山间小路"])["offset"] == 4
        assert all(hashlib.sha256(p.read_bytes()).digest() == digest for p, digest in originals.items())
        print("PASS unified shelf, retry, offline playback, space management, late drafts, account isolation and originals")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
