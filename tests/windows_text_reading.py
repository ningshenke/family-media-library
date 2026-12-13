"""Check the shared text reader in a browser against a disposable Windows Host."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


def prepare(guest, code, account):
    token = guest.call("/auth/setup", "POST", dict(account, code=code))["token"]
    client = Client(guest.base, token)
    body = "\n".join(
        f"第{i}章　{title}\n" + "\n".join(
            f"　　第{line}行，灯影🌙渐远。" + ("晚风拂过水面，山间亮起了渔火。" * 4 if line % 9 == 3 else "")
            for line in range(100)
        ) for i, title in enumerate(["潮生", "渡月", "归来"], 1)
    )
    name = urlencode({"name": "山海夜航.txt"})
    book = client.call("/books?" + name, "POST", body.encode())["id"]
    path = "/books/" + book
    client.call(path + "/shelf", "PUT", dict(on=True), 204)
    return client, path


def exercise(directory, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(directory, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        text = client.call(path + "/pages/0")["text"]
        start, end = text.index("第4行"), text.index("第5行") + 3
        quote = text[start:end]
        client.call(path + "/annotations", "POST", dict(
            page=0, offset=start, endOffset=end, quote=quote, color="amber", note="跨段", tags=[]))
        client.call(path + "/bookmarks", "POST", dict(page=0, offset=start))
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("text_reading_browser.cjs"))
            assert "layoutRestored" in result.split("### Ran Playwright code")[0]
        detail = client.call(path)
        state = detail["page"], detail["offset"], detail["revision"]
        last_chapter = detail["toc"][-1]
        assert state[:2] == (last_chapter["page"], last_chapter.get("offset", 0)) and state[2] > 1, state
        mark, = client.call("/me/annotations?book=" + path.split("/")[-1])["items"]
        assert (mark["offset"], mark["endOffset"], mark["quote"]) == (start, end, quote)
        bookmark, = client.call("/me/bookmarks?book=" + path.split("/")[-1])["items"]
        assert bookmark["offset"] == start
        print("PASS large-type line coverage forward and backward, layout, rotation, chapter preview, annotation, bookmark, search and offline resume")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
