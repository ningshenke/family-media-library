"""Swipe between real reading positions on a disposable Android WebView."""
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
    titles = ["春山", "灯下客", "夜航"]
    for index, name in enumerate(titles):
        (folder / (name + ".txt")).write_text(
            f"第{index + 1}章 潮生\n" + (name + "。晚风缓缓穿过山林，吹向远方。\n") * 500, encoding="utf8"
        )

    def find(text):
        return next((node.get("bounds") for node in controls(adb) if node.get("text") == text), None)

    def swipe(direction):
        left, top, right, bottom = map(int, re.findall(r"\d+", wait_for(lambda: find("继续阅读"), "resume")))
        y = str((top + bottom) // 2)
        middle, span = (left + right) // 2, (right - left) // 3
        adb("shell", "input", "swipe", str(middle + direction * span), y, str(middle - direction * span), y, "350")

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST")["failed"]
        paths = {book["title"]: "/books/" + book["id"] for book in client.call("/books")}
        for i, name in enumerate(titles):
            client.call(paths[name] + "/progress", "PUT", dict(page=i, offset=14, revision=0))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        wait_for(lambda: find("1 / 3"), "first book")
        for step, page in [(1, 2), (1, 3), (-1, 2)]:
            swipe(step)
            wait_for(lambda: find(f"{page} / 3"), f"book {page}")
        for i, name in enumerate(titles):
            saved = client.call(paths[name])
            assert (saved["page"], saved["offset"], saved["revision"]) == (i, 14, 1)
        print("PASS WebView horizontal gestures over resume without opening or changing the books", flush=True)
        tap_control(adb, "text", "继续阅读")
        wait_for(lambda: any("灯下客。晚风" in n.get("text", "") for n in controls(adb)), "middle novel")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("继续阅读"), "home")
        print("PASS tap resumes selected novel and system Back restores home", flush=True)
        def shortcut():
            return next((n.get("bounds") for n in controls(adb)
                         if n.get("text", "").startswith("继续阅读《春山》")), None)

        left, top, right, bottom = map(int, re.findall(r"\d+", wait_for(shortcut, "second reading shortcut")))
        assert bottom > top and right > left
        adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))
        wait_for(lambda: any("春山。晚风" in n.get("text", "") for n in controls(adb)), "one tap opens companion")
        saved = client.call(paths["春山"])
        assert (saved["page"], saved["offset"]) == (0, 14)
        print("PASS direct reading shortcut opened the correct saved page and offset", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
