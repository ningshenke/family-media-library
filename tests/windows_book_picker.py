"""Download chapter ranges, extend them and verify the offline content."""
import argparse
from base64 import b64encode
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode
from urllib.request import Request

from browser_session import browser_session
from notebook import Client, HTTP
from publication_navigation import sample
from windows_comic_upgrade import windows_host
from windows_novel_navigation import prepare


def check_opds(client, path, expected):
    credentials = client.call("/opds/credentials", "POST", dict(name="测试阅读器"))
    pair = credentials["username"] + ":" + credentials["password"]
    headers = {"Authorization": "Basic " + b64encode(pair.encode()).decode()}
    with HTTP.open(Request(client.base + "/opds", headers=headers), timeout=10) as feed:
        catalog = feed.read().decode()
        assert "青山渡" in catalog and "白鹭" in catalog and path + "/content" in catalog
    with HTTP.open(Request(client.base + "/opds" + path + "/content", headers=headers), timeout=10) as file:
        assert file.read() == expected


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client, novel = prepare(guest, code, login)
        meta = client.call(novel + "/metadata")
        changes = dict(author="白鹭", series="晚风", tags=["长篇"])
        client.call(novel + "/metadata", "PATCH", dict(revision=meta["revision"], changes=changes))
        check_opds(client, novel, next((root / "books").rglob("*.txt")).read_bytes())
        member = dict(name="家人", password=secrets.token_hex(12))
        client.call("/users", "POST", member)
        other = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        assert other.call(novel + "/metadata")["fields"]["author"] == "白鹭"
        other.call(novel + "/metadata", "PATCH", dict(revision=1, changes=dict(title="其他书")), 403)
        other.call(novel + "/cover?revision=0", "PUT", b"no image", 403)
        assert other.call(novel)["revision"] == 0
        title, epub = sample(dock_repeats=4300)
        path = "/books/" + client.call("/books?" + urlencode({"name": title+".epub"}), "POST", epub)["id"]
        _, dock, fruit, accounts, _ = client.call(path)["publicationToc"]
        assert dock["page"] < fruit["page"] == accounts["page"] and fruit["offset"] > 0
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("book_picker_browser.cjs"))
            assert "pickerOK" in result.split("### Ran Playwright code")[0]
        assert client.call(novel)["page"] == 162
        assert other.call(novel)["revision"] == 0
        saved = client.call(path)
        assert (saved["page"], saved["offset"]) == (fruit["page"], fruit["offset"])
        print("PASS catalogue permissions, chapter ranges, partial repair, verified reuse, EPUB offsets and sync")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), args.host)
