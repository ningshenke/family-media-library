"""Read an account's private cross-book index with the network disconnected."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from windows_text_reading import prepare, browser_session, windows_host


def exercise(directory, host):
    login = dict(name="馆员", password=secrets.token_hex(15))
    with windows_host(directory, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        client.call("/users", "POST", dict(login, name="家人"))
        text = client.call(path + "/pages/0")["text"]
        start = text.index("第5行")
        client.call(path+"/annotations", "POST", dict(
            page=0, offset=start, endOffset=start+7, quote=text[start:start+7],
            note="山路上的灯火🌙", color="blue", tags=["山水", "夜读"]))
        client.call(path+"/bookmarks", "POST", dict(page=1, offset=5))
        client.call(path+"/progress", "PUT", dict(page=1, offset=11, revision=0))
        other = "第一章　春水\n" + "".join(f"春风{i}，轻舟过桥。" for i in range(45))
        title = urlencode(dict(name="春日来信.txt"))
        book = client.call("/books?" + title, "POST", other.encode())["id"]
        second = "/books/" + book
        body = client.call(second + "/pages/0")["text"]
        for i in range(45):
            client.call(second + "/bookmarks", "POST", dict(page=0, offset=body.index(f"春风{i}，")))
        client.call(second + "/annotations", "POST", dict(page=0, offset=0, endOffset=5,
                    quote=body[:5], note="", color="green", tags=["山水"]))
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("offline_notebook_browser.cjs"))
            assert "localNotebookOK" in result.split("### Ran Playwright code")[0]
        restored = client.call(path)
        assert (restored["page"], restored["offset"]) == (0, start)
        synced, = client.call("/me/notebook/export?book=" + path.split("/")[-1])["items"]
        assert synced["note"] == "离线补记 · 山路上的灯火🌙" and synced["offset"] == start
        assert client.call(second)["offset"] == body.index("春风44，")
        print("PASS cross-book search, partial pages, cold reopen, stale bookmarks, corrupt pages, reconnect and isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
