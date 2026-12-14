"""Check local fallback illustrations and independent shelf preferences on a disposable host."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from comic_groups import picture
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        titles = ["青鸟", "从落雪的第一个清晨到海边的最后一座灯塔（第二卷）",
                  "Far Beyond the Clouds • Vol. 3", "西窗", "春日来信", "雨后的花园",
                  "山中来信" * 10 + "第009卷", "遥远的群山"]
        for index, title in enumerate(titles):
            text = (title + "\n第一章 入山\n" + "窗外飞过了一只青鸟。\n" * 300).encode()
            book = client.call("/books?" + urlencode(dict(name=title+".txt")), "POST", text)["id"]
            path = "/books/" + book
            client.call(path+"/shelf", "PUT", dict(on=True), 204)
            if index == 0:
                revision = client.call(path+"/metadata")["cover"]["revision"]
                client.call(path+"/cover?revision="+str(revision), "PUT", picture(72))
            if index in (3, 5):
                client.call(path+"/progress", "PUT", dict(page=1, offset=30, revision=0))

        def snapshot():
            return {b["id"]: (b["onShelf"], b["cover"], b["page"], b["progressRevision"])
                    for b in client.call("/books")}

        before = snapshot()
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("bookplates_browser.cjs"))
            assert "bookplatesOK" in result.split("### Ran Playwright code")[0]
        assert snapshot() == before
        print("PASS covers, damaged image recovery, reloaded views, position and unchanged records")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
