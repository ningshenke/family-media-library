"""Verify personal issue search and mixed results on the packaged Windows service."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from audio_uploads import sample
from browser_session import browser_session
from comic_series import pdf
from notebook import Client
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_home import prepare


def exercise(root, args):
    prepare(root, args.ffmpeg)
    for n in range(18):
        (root / "books" / f"山间随笔 {n:02}.txt").write_text(f"第一章 春游\n山间小径 {n}", encoding="utf8")
    (root / "music/清晨/山雀.wav").write_bytes(sample(70))
    (root / "books/云海行舟/第003话 下.pdf").write_bytes(pdf(.84))
    login = dict(name="馆员", password=secrets.token_hex(14))
    member = dict(name="家人", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", member)
        other = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        for category in ("books", "music", "audiobooks"):
            client.call("/" + category + "/scan", "POST")
        scan_video(client)
        group, = client.call("/comic-series")
        chapters = group["chapters"]
        assert len(chapters) == 8
        book = "/books/" + chapters[2]["book"]
        client.call(book + "/progress", "PUT", dict(page=1, offset=0, revision=0))
        client.call(book + "/shelf", "PUT", dict(on=True), 204)

        def lookup(user, term):
            return user.call("/library-search?" + urlencode(dict(q=term, kind="comics")))["groups"][0]["items"]

        title = "云海行舟"
        legacy = client.call("/library-search?" + urlencode(dict(q=title)))["groups"]
        assert [g["kind"] for g in legacy] == ["books", "videos", "music", "audiobooks"]
        guest.call("/library-search?q=abc&withComics=true", status=401)
        assert lookup(other, title)[0]["id"] == chapters[1]["book"]
        assert lookup(client, title)[0]["id"] == chapters[2]["book"]
        assert [r["id"] for r in lookup(client, title + " 第３話")] == [c["book"] for c in chapters[3:5]]
        assert lookup(client, title + "第003话 下")[0]["id"] == chapters[4]["book"]
        assert not lookup(client, title + " 第30话")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("family_scopes_browser.cjs"))
            assert "scopesOK" in result.split("### Ran Playwright code")[0]
        assert client.call("/books/" + chapters[4]["book"])["revision"] > 0
        assert other.call("/books/" + chapters[4]["book"])["revision"] == 0
        assert lookup(other, title)[0]["id"] == chapters[1]["book"]
        print("PASS switching scopes, categories, paging, media, comic resume, duplicate issues, Back and member isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
