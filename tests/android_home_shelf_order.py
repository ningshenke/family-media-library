"""Use the installed app to change Home layout and return to the second page."""
import argparse
from contextlib import closing
from pathlib import Path
import re
import secrets
import sqlite3
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from notebook import Client
from shelf_volumes import prepare
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        def match():
            return next((n.get("bounds") for n in controls(adb) if n.get("enabled") == "true" and
                         any(n.get(key, "").strip().startswith(label) for key in ("text", "content-desc"))), None)
        x, y, right, bottom = map(int, re.findall(r"\d+", wait_for(match, label, 38)))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def text(needle):
        return any(needle in n.get("text", "") for n in controls(adb))

    account = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        client.call("/users", "POST", dict(name="other", password=secrets.token_hex(12)))
    books = prepare(root)
    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        db.executemany("INSERT INTO pages(book,number,heading,body) VALUES(?,?,NULL,?)",
                       ((books[9927][0], page, "星河灿烂。" * 50) for page in range(10)))
    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base
        path = "/books/" + books[9927][0]
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        tap("筛选与排序")
        tap("切换到列表")
        wait_for(lambda: text("10000 部") and text("下一页"), "compact Home")
        tap("下一页")
        wait_for(lambda: text("合成藏书 009927"), "second page")
        tap("合成藏书 009927")
        wait_for(lambda: client.call(path)["revision"] > 0, "read book in second batch")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: text("合成藏书 009927") and text("上一页"), "restored list")
        tap("上一页")
        wait_for(lambda: text("合成藏书 009998"), "back on first page")
        adb("shell", "input", "swipe", "500", "420", "500", "1950", "320")
        tap("筛选与排序")
        tap("切换到封面")
        wait_for(lambda: text("书架下一") and text("合成藏书 009998"), "cover preview")
        print("PASS installed APK, Home list, second page, saved progress, Back and cover view")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), parser.parse_args())
