"""Swipe and choose pages on a disposable Android WebView."""
import argparse
from pathlib import Path
import secrets
import re
import tempfile
from urllib.parse import urlsplit
from zipfile import ZipFile

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_strip import landscape


def exercise(root, args):
    adb = install_emulator_apk(args)
    (root / "books").mkdir()
    with ZipFile(root / "books" / "山野行记.cbz", "w") as volume:
        for i in range(29):
            volume.writestr(f"{i:02}.png", landscape(i))

    def labels():
        return {n.get("text") for n in controls(adb)}

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=90)["failed"]
        book, = client.call("/books")
        path = "/books/" + book["id"]
        client.call(path + "/progress", "PUT", dict(page=14, revision=0))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap_control(adb, "text", "继续阅读")

        def bounds(name):
            return next((n.get("bounds") for n in controls(adb) if n.get("text") == name), None)

        wait_for(lambda: "15 / 29" in labels(), "saved page")
        tap_control(adb, "text", "15 / 29")
        row = wait_for(lambda: bounds("第 15 页"), "selected page")
        left, top, right, bottom = map(int, re.findall(r"\d+", row))
        x, y = (left + right) // 2, str((top + bottom) // 2)
        adb("shell", "input", "swipe", str(x), y, str(max(12, x-330)), y, "380")
        wait_for(lambda: "第 29 页" in labels(), "next group by swipe")
        assert client.call(path)["revision"] == 1
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: "15 / 29" in labels(), "Back to the original page")
        tap_control(adb, "text", "15 / 29")
        tap_control(adb, "text", "第 17 页")
        wait_for(lambda: "17 / 29" in labels(), "picked page")
        saved = client.call(path)
        assert (saved["page"], saved["revision"]) == (16, 2)
        print("PASS Android page group swipe, system Back, direct page and one saved change")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
