"""Use generated originals only. Exercise the site quota and the per-account budget."""
import argparse
import hashlib
from pathlib import Path
import secrets
import tempfile

from audio_uploads import sample
from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_downloads import contents
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    song = root / "music/清晨/潮声.wav"
    song.parent.mkdir(parents=True)
    song.write_bytes(sample(390))
    book = root / "books/春雨.txt"
    book.parent.mkdir()
    book.write_text("第一章 回家\n"+"一场雨落下来。\n"*6000, "utf8")
    originals = contents(root)
    account = dict(name="sample", password=secrets.token_hex(12))
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        client.call("/users", "POST", dict(account, name="second"))
        client.call("/music/scan", "POST")
        client.call("/books/scan", "POST")
        data = client.call(ROUTE)
        rows = [dict(kind=i["kind"], id=i["id"]) for i in data["files"] if i["kind"] == "music"]
        assert len(rows) == 1
        change(client, ROUTE, data, op="create", category="folder", name="出门", files=rows)
        with browser_session(guest.base, root, account["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "budgetOK" in result and hashlib.sha256(song.read_bytes()).hexdigest() in result, result[:240]
        assert contents(root) == originals
        print("PASS concurrent claims, site quota, preflight, revised limit during transfer, restart, same range, payload hash, book and account isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
