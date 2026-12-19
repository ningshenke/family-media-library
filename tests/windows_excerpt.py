"""Check extending a native selection without ever navigating to later pages."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    raw = "".join(f"{i:04}渡𠮷🌙风雨。" for i in range(925))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        book = client.call("/books?" + urlencode({"name": "江上.txt"}), "POST",
                           ("第一章　渡口\n" + raw).encode())["id"]
        path = "/books/" + book
        client.call(path + "/shelf", "PUT", dict(on=True), 204)
        assert client.call(path + "/pages/1")["text"] == raw[:500]
        client.call(path + "/progress", "PUT", dict(page=0, offset=0, revision=0))
        start = client.call(path)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("excerpt_browser.cjs"))
            assert "excerptOK" in result.split("### Ran Playwright code")[0]
    with windows_host(root, host) as (guest, _):
        client.base = guest.base
        state = client.call(path)
        assert all(state[k] == start[k] for k in ("page", "offset", "revision"))
        items = client.call("/me/annotations?book=" + book)["items"]
        assert len(items) == 2
        for offset, end, note in [(20, 1107, "江上初晴"), (70, 1717, "离线长摘录")]:
            saved, = [n for n in items if n["note"] == note]
            assert saved["anchor"] == "matched" and saved["quote"] == raw[offset:end]
            assert (saved["page"], saved["offset"], saved["endOffset"]) == (1, offset, end)
            assert "".join(part["quote"] for part in saved["parts"]) == saved["quote"]
            assert len(saved["parts"]) == (end + 499) // 500
        print("PASS full quotes and unique notes after restart, unchanged reading position and revision")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
