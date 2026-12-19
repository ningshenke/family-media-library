"""Tap personal organization controls in an installed APK on a disposable emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from windows_chapter_opening import sample
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(name):
        def bounds():
            return next((n.get("bounds") for n in controls(adb)
                         if name in (n.get("text"), n.get("content-desc"))), None)

        x, y, right, bottom = map(int, re.findall(r"\d+", wait_for(bounds, name)))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, path = sample(guest, code, login)
        route = "/me/organizer"
        home = client.call(route)
        item = dict(kind="books", id=path.split("/")[-1])
        change = dict(op="create", category="tag", name="夜读", files=[item])
        client.call(route, "PUT", dict(owner=home["owner"], revision=home["revision"], change=change))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        for title in ("我的", "我的文件", "详细信息"):
            tap(title)
        wait_for(lambda: client.call(route)["layout"] == "details", "layout from phone")
        tap("标签")
        tap("新建标签")
        wait_for(lambda: any(n.get("text") == "保存" for n in controls(adb)), "tag editor")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        # The IME normally consumes Back before the foreground dialog.
        if any(n.get("text") == "保存" for n in controls(adb)):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("夜读 1 项")
        tap("隐藏标签")
        wait_for(lambda: not client.call("/books"), "file hidden on server")
        print("PASS phone detail view, tag and cross-client hide", flush=True)
        for title in ("隐藏区", "恢复标签 · 夜读", "全部文件", "打开 海上行记"):
            tap(title)
        wait_for(lambda: any(n.get("text") == "排版" for n in controls(adb)), "reading")
        assert client.call("/books")[0]["id"] == item["id"]
        print("PASS restore tag and open novel on phone", flush=True)
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any(n.get("text") == "关闭我的文件" or n.get("content-desc") == "关闭我的文件"
                             for n in controls(adb)), "system back to files")
        print("PASS system Back returns to personal files", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
