"""Offline review revisions, a concurrent remote writer and a lost response."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from comic_series import docker_host
from notebook import Client
from notebook_groups import prepare
from windows_comic_upgrade import windows_host


def setup(guest, code, login):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    assert client.call("/books/scan", "POST")["failed"] == 0
    books = {b["title"]: b["id"] for b in client.call("/books")}
    for title in ("秋日", "夜渡", "旧城"):
        path = "/books/"+books[title]+"/review"
        first = client.call(path, "PUT", dict(revision=0, body=title+"原评"))
        if title == "夜渡":
            client.call(path, "PUT", dict(revision=first["revision"], body=""))
    return client, books


def exercise(root, serve, host):
    prepare(root)
    login = dict(name="sample", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        client, ids = setup(guest, code, login)
        peer = dict(login, name="peer")
        client.call("/users", "POST", peer)
        other = Client(guest.base, guest.call("/auth/login", "POST", peer)["token"])
        path = "/me/notebook/export?"
        guest.call(path+"syncReview=1", status=401)
        client.call(path+"syncReview=1", status=400)
        client.call(path+"syncReview=1&space=hidden&book="+ids["秋日"], status=400)
        for title, body, revision in [("秋日", "秋日原评", 1), ("冬雪", "", 0), ("夜渡", "", 2)]:
            query = path+urlencode(dict(book=ids[title]))
            assert "reviewState" not in client.call(query)
            result = client.call(query+"&syncReview=1")["reviewState"]
            assert result["body"] == body and result["revision"] == revision
            assert other.call(query+"&syncReview=1")["reviewState"]["body"] == ""
        print("PASS single-book sync, empty revisions, legacy exports and member isolation")
        script = Path(__file__).with_name("offline_reviews_browser.cjs")
        autumn = "/books/"+ids["秋日"]+"/review"
        winter = "/books/"+ids["冬雪"]+"/review"
        night = "/books/"+ids["夜渡"]+"/review"
        with browser_session(guest.base, root, login["password"]) as run:
            assert "offlineSaved" in run(script)
            assert client.call(autumn)["body"] == "秋日原评" and client.call(winter)["revision"] == 0
            client.call(autumn, "PUT", dict(revision=1, body="电脑端新评"))
            client.call(night, "PUT", dict(revision=2, body="另一端夜评"))
            print("PASS cold offline edits and removal protection")
            assert "offlineResolved" in run(script)
        assert client.call(autumn)["body"] == "合并后的秋日书评"
        assert client.call(autumn)["revision"] == 3
        assert client.call(winter)["body"] == "冬雪新评🌙" and client.call(winter)["revision"] == 1
        assert client.call(night)["body"] == "另一端夜评" and client.call(night)["revision"] == 3
        assert not other.call(autumn)["body"]
        final = client.call("/books/"+ids["山间"]+"/review")
        assert final["body"] == "山间定稿" and final["revision"] == 2
        cleared = client.call("/books/"+ids["旧城"]+"/review")
        assert cleared["body"] == "" and cleared["revision"] == 2
    with serve(root, host) as (guest, _):
        client.base = guest.base
        assert client.call(autumn)["body"] == "合并后的秋日书评"
        assert client.call(winter)["revision"] == 1
        print("PASS lost response, two conflict choices, isolation and restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--host", type=Path)
    source.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), windows_host if args.host else docker_host, args.host or args.image)
