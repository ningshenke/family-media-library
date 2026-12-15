"""Exercise private notebook navigation and export using a disposable Windows Host."""
import argparse
import json
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from windows_text_reading import Client, browser_session, windows_host


def exercise(root, host):
    password = secrets.token_hex(14)
    with windows_host(root, host, setup=True) as (guest, code):
        session = guest.call("/auth/setup", "POST", dict(name="馆员", password=password, code=code))
        client = Client(guest.base, session["token"])
        story = "第一章 潮生\n" + "".join(f"第{i}行，灯影🌙。" for i in range(46))
        path = "/books/" + client.call("/books?" + urlencode({"name": "山海夜航.txt"}), "POST", story.encode())["id"]
        client.call(path + "/shelf", "PUT", dict(on=True), 204)
        client.call("/users", "POST", dict(name="家人", password=password))
        source = client.call(path + "/pages/0")["text"]
        for i in range(46):
            client.call(path + "/bookmarks", "POST", dict(page=0, offset=source.index(f"第{i}行")))
        start = source.index("灯影")
        for index, text in enumerate(["", "灯影后面是月亮🌙，<b>留作对照</b>"]):
            pos = start + index
            client.call(path + "/annotations", "POST", dict(page=0, offset=pos, endOffset=pos+3,
                        quote=source[pos:pos+3], color="blue", note=text, tags=["初读"]))
        book = client.call("/books?" + urlencode({"name": "渡口.txt"}), "POST", "晨𠮷初渡，舟行不息。".encode())["id"]
        target = "/books/" + book
        client.call(target + "/bookmarks", "POST", dict(page=0, offset=3))
        client.call(target + "/annotations", "POST", dict(
            page=0, offset=1, endOffset=3, quote="𠮷初", color="amber", note="初读", tags=["渡", "山川"]))
        client.call(target + "/review", "PUT", dict(body="舟上的书评", revision=0))
        with browser_session(guest.base, root, password) as run:
            result = run(Path(__file__).with_name("personal_notebook_browser.cjs"))
            assert "notebookOK" in result.split("### Ran Playwright code")[0]
        assert client.call(path)["offset"] == source.index("第0行")
        assert len(client.call("/me/notebook/export")["bookmarks"]) == 47
        print("PASS notebook search, filters, 2 batches, focus, return, failed requests and account isolation", flush=True)
        with browser_session(guest.base, root, password) as run:
            result = run(Path(__file__).with_name("notebook_browser.cjs"))
            assert "downloaded" in result.split("### Ran Playwright code")[0]
        data = json.loads((root / "notebook.json").read_text("utf8"))
        assert not data["items"] and [b["quote"] for b in data["bookmarks"]] == ["渡，舟行不息。"]
        md = (root / "notebook.md").read_text("utf8")
        assert "在网页写下的书评" in md and "𠮷初" in md and "灯影" not in md
        print("PASS filtered bookmark JSON, Markdown export, saved book review and Unicode offset", flush=True)

        archive = client.call("/me/notebook/export?book=" + book)
        note, = archive["items"]
        mark, = archive["bookmarks"]
        note["note"] = "江岸初读"
        (root / "FamilyNotesFixture.json").write_text(json.dumps(archive, ensure_ascii=False), "utf-8-sig")
        client.call("/me/annotations/" + str(note["id"]), "PUT", dict(
            revision=note["revision"], color="green", note="设备上的笔记", tags=[]))
        client.call("/me/bookmarks/" + str(mark["id"]), "DELETE", status=204)
        client.call(target + "/review", "PUT", dict(body="设备上的书评", revision=2))
        client.call(target + "/metadata", "PATCH", dict(revision=0, changes=dict(title="河口再读")))
        with browser_session(guest.base, root, password) as run:
            result = run(Path(__file__).with_name("notebook_restore_browser.cjs"))
            assert "selectedRestore" in result.split("### Ran Playwright code")[0]
        after = client.call("/me/notebook/export?book=" + book)
        assert after["items"][0]["note"] == "江岸初读" and after["bookmarks"][0]["offset"] == 3
        assert client.call(target + "/review")["body"] == "设备上的书评"
        print("PASS restore selected note and bookmark while retaining the current review")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
