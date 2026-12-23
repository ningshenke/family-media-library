"""Recover an open file after the OS reclaims the background app process."""
import argparse
from contextlib import closing
from pathlib import Path
import re
import secrets
import sqlite3
import tempfile
import time
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home_history import seed
from windows_organizer_all import change, route


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        def locate():
            return next((node.get("bounds") for node in controls(adb)
                         if label in (node.get("text"), node.get("content-desc"))
                         and node.get("enabled") == "true"), None)
        press(wait_for(locate, label))

    def press(bounds):
        x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", dict(name="other", password=secrets.token_hex(12)))
    books, _ = seed(root, 130, 0)
    target = books[48][0]
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        db.executemany("INSERT INTO pages(book,number,heading,body) VALUES(?,?,NULL,?)",
                       ((target, page, "山间来信。" * 50) for page in range(10)))
    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base
        refs = [dict(kind="books", id=key) for key, _ in books]
        before = change(client, route(), client.call(route()), op="create",
                        category="folder", name="旅途", files=refs)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, login)

        def label(value):
            return any(value in n.get("text", "") for n in controls(adb))

        for name in ("我的", "我的文件", "虚拟文件夹", "旅途 130 项", "后一页"):
            tap(name)
        tap("文件详情 合成藏书 000048")
        wait_for(lambda: label("读到第 2 页"), "initial point")
        proc = "dev.readerrs.app"
        pid = adb("shell", "pidof", proc)
        assert pid.isdigit()
        adb("shell", "input", "keyevent", "KEYCODE_HOME")
        time.sleep(2)
        adb("shell", "am", "kill", proc)
        wait_for(lambda: not adb("shell", "pidof dev.readerrs.app || true"), "background process death")
        print("PASS background process reclaimed", flush=True)
        # The file moves from page two to page one while the app is gone.
        change(client, route(), before, op="hide", files=[refs[0]], hidden=True)
        client.call("/books/" + target + "/progress", "PUT", dict(page=6, offset=0, revision=1))
        adb("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN",
            "-c", "android.intent.category.LAUNCHER", "-f", "0x10200000", "-n",
            "dev.readerrs.app/.MainActivity")
        new_pid = adb("shell", "pidof", proc)
        assert new_pid.isdigit() and new_pid != pid
        wait_for(lambda: label("读到第 7 页"), "new progress after process death")
        assert label("合成藏书 000048")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: label("1 / 3"), "relocated file on first page")
        assert label("合成藏书 000048")
        tap("回到顶部，查看筛选")
        wait_for(lambda: label("旅途"), "restored folder")
        assert label("129 项")
        print("PASS new Android PID, correct file in a shifted page, current point, Back and folder")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
