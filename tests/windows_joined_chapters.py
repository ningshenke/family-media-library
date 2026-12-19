"""Check text screens spanning several chapters against the Windows host."""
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
    user = Client(guest.base, token)
    chapters = []
    for i, count in enumerate([3, 4, 25, 5, 43, 4, 1, 8, 21, 1], 1):
        body = "".join(f"{i:02}{j:02}江风拂过渡口，船夫撑开一把伞。" for j in range(count))
        title = "一封来自江南的旧信和一个等了许多年的约定" if i in (2, 5) else "过江"
        chapters.append(f"第{i}章 {title}\n" + body)
    name = urlencode({"name": "渡口札记.txt"})
    path = "/books/" + user.call("/books?" + name, "POST", "\n".join(chapters).encode())["id"]
    user.call(path + "/shelf", "PUT", dict(on=True), 204)
    user.call(path + "/progress", "PUT", dict(page=0, offset=0, revision=0))
    return user, path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        login = dict(name="馆员", password=secrets.token_hex(14))
        with windows_host(root, args.host, setup=True) as (guest, code):
            user, path = sample(guest, code, login)
            for name in ("joined_chapters_browser", "joined_chapters_boundary"):
                with browser_session(guest.base, root, login["password"]) as run:
                    result = run(Path(__file__).with_name(name + ".cjs"))
                    assert "joinedOK" in result.split("### Ran Playwright code")[0]
            print("PASS chapter filling, exact text, retry, reverse, restart, notes, focus and offline limits")
