"""Exercise chapter openings against an isolated Windows server."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


def sample(guest, code, login):
    token = guest.call("/auth/setup", "POST", dict(login, code=code))["token"]
    client = Client(guest.base, token)
    # A long unbroken paragraph puts the heading on its own storage page.
    body = "".join(f"第{i:03}句，灯影🌙渐远，渔火照亮了归途。" for i in range(1, 75))
    novel = "第一章　潮生\n" + body + "\n第二章　空章\n第三章　渡月\n夜色中的灯塔。"
    name = urlencode({"name": "海上行记.txt"})
    path = "/books/" + client.call("/books?" + name, "POST", novel.encode())["id"]
    client.call(path + "/shelf", "PUT", dict(on=True), 204)
    assert client.call(path + "/pages/0")["text"] == "第一章　潮生"
    assert client.call(path + "/pages/1")["text"].startswith("第001句")
    client.call(path + "/progress", "PUT", dict(page=0, offset=2, revision=0))
    return client, path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        login = dict(name="馆员", password=secrets.token_hex(14))
        with windows_host(root, args.host, setup=True) as (guest, code):
            sample(guest, code, login)
            with browser_session(guest.base, root, login["password"]) as run:
                result = run(Path(__file__).with_name("chapter_opening_browser.cjs"))
                assert "openingOK" in result.split("### Ran Playwright code")[0]
            with browser_session(guest.base, root, login["password"]) as run:
                result = run(Path(__file__).with_name("chapter_opening_boundary.cjs"))
                assert "boundaryOK" in result.split("### Ran Playwright code")[0]
            print("PASS heading preview, retry, first unread line, chapter and offline boundaries")
