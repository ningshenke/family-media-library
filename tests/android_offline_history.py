"""Use only an explicitly selected disposable emulator and synthetic books."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, focus_back, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)

    def visible(label):
        return any(n.get("text") == label for n in controls(adb))

    def tap(label):
        tap_control(adb, "text", label)

    prepare(root, 3, with_directory=True)
    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert not admin.call("/books/scan", "POST")["failed"]
        group, = admin.call("/comic-series")
        for i in (1, 2, 3):
            book = group["chapters"][i]["book"]
            admin.call("/books/" + book + "/progress", "PUT", dict(page=1, revision=0))
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("选话，共 3 话"), "online single-series home")
        tap("选话，共 3 话")
        wait_for(lambda: visible("全部章节"), "online comic details")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: not visible("全部章节"), "return to online home")
        tap_control(adb, "content-desc", "下载漫画")
        wait_for(lambda: visible("选第 3 话"), "download from most recent issue")
        tap("整套全选")
        wait_for(lambda: any(n.get("text", "").startswith("已选 4 项") for n in controls(adb)), "all issues with cover")
        tap("下载所选")
        wait_for(lambda: visible("漫画已下载 4 项。"), "downloaded series", 55)
        print("PASS signed APK stored three issues plus the cover", flush=True)

    # enter_room force-stops the application. The server is no longer running.
    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible("离线选话"), "cold offline shelf")
    def press(prefix):
        def locate():
            return next((node.get("bounds") for node in controls(adb)
                         if any((node.get(k) or "").startswith(prefix) for k in ("text", "content-desc"))), None)
        left, top, right, bottom = map(int, re.findall(r"\d+", wait_for(locate, prefix)))
        adb("shell", "input", "tap", str((left+right)//2), str((top+bottom)//2))

    width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])
    point = [str(width//2), str(height//2)]

    def inspect(label):
        focus_back(adb, point, label)
        adb("shell", "input", "tap", *point)
        adb("shell", "input", "tap", *point)
        wait_for(lambda: visible("关闭大图"), "double tap offline")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible(label) and not visible("关闭大图"), "return to same local page")

    press("分话记录")
    press("第001话")
    wait_for(lambda: visible("2 / 3 页"), "CBZ on saved page with server stopped")
    inspect("2 / 3 页")
    adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
    wait_for(lambda: visible("3 / 3 页"), "new page stored offline")
    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible("阅读 · 第001话"), "most recently opened issue")
    press("分话记录")
    press("第002话")
    wait_for(lambda: visible("2 / 2 页"), "PDF at saved position after process restart")
    inspect("2 / 2 页")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("阅读 · 第002话"), "returned from the PDF")
    print("PASS host stopped, CBZ history, volume key, restart, PDF history and Back")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
