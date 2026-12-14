"""Swipe a personal bookshelf on the release WebView using disposable books only."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)
    folder = root / "books"
    folder.mkdir()
    titles = ["春山", "灯下客", "夜航", "潮生", "远山", "春风", "江水", "行舟"]
    for name in titles:
        (folder / (name + ".txt")).write_text(
            "第一章 潮生\n" + (name + "。微风缓缓穿过山林，吹向远方。\n") * 200, encoding="utf8")

    def covers():
        return {n.get("text"): n.get("bounds") for n in controls(adb)
                if n.get("text", "").startswith("打开《")}

    def swipe(row, direction):
        boxes = [list(map(int, re.findall(r"\d+", bounds))) for bounds in row.values()]
        left, right = min(b[0] for b in boxes), max(b[2] for b in boxes)
        y = str((boxes[0][1] + boxes[0][3]) // 2)
        middle, span = (left + right) // 2, (right - left) // 3
        adb("shell", "input", "swipe", str(middle + direction * span), y, str(middle - direction * span), y, "350")

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST")["failed"]
        for book in client.call("/books"):
            client.call("/books/" + book["id"] + "/shelf", "PUT", dict(on=True), 204)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        first = wait_for(covers, "book covers")
        assert 2 <= len(first) <= 4
        swipe(first, 1)
        second = wait_for(lambda: row if (row := covers()) and not row.keys() & first.keys() else None,
                          "next shelf row")
        swipe(second, -1)
        wait_for(lambda: covers().keys() == first.keys(), "original row")
        tap_control(adb, "text", "书架下一排")
        wait_for(lambda: covers().keys() == second.keys(), "same second row by button")
        books = client.call("/books")
        assert len(books) == len(titles) and all(b["page"] is None and b["onShelf"] for b in books)
        print("PASS WebView bookshelf swipe, reverse, arrow and intact shelf with no progress writes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
