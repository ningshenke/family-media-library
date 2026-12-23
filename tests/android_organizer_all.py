"""Organize a complete search result using the signed APK in an isolated emulator."""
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
from windows_organizer_all import route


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
    books, comics = seed(root, 380, 241)
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        db.executemany("INSERT INTO pages(book,number,heading,body) VALUES(?,?,NULL,?)",
                       ((books[0][0], page, "山间来信。" * 50) for page in range(10)))
    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, login)
        wait_for(lambda: any("合成藏书" in n.get("text", "") for n in controls(adb)), "loaded library")
        def on_page(n):
            return any(f"第 {n} / 13 页" in node.get("text", "") for node in controls(adb))

        tap("我的")
        tap("我的文件")

        def first_button(prefix):
            return next((node.get("bounds") for node in controls(adb)
                         if node.get("class") == "android.widget.Button"
                         and any(node.get(attr, "").startswith(prefix)
                                 for attr in ("text", "content-desc"))), None)

        def hold(bounds):
            x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
            point = (str((x+right)//2), str((y+bottom)//2))
            adb("shell", "input", "swipe", *point, *point, "780")

        hold(wait_for(lambda: first_button("打开 "), "file cover"))
        wait_for(lambda: first_button("取消 (1)"), "long press")
        press(wait_for(lambda: first_button("选中 "), "next cover"))
        tap("刷新")
        tap("取消 (2)")
        press(wait_for(lambda: first_button("文件详情 "), "file details"))
        wait_for(lambda: first_button("选中此项"), "details open")

        def at_page(page):
            return any(f"读到第 {page} 页" in n.get("text", "") for n in controls(adb))

        wait_for(lambda: at_page(2), "initial reading point")
        revision = 1
        for delay, target in [(0, 7), (3, 9)]:
            adb("shell", "input", "keyevent", "KEYCODE_HOME")
            time.sleep(delay)
            revision = client.call("/books/" + books[0][0] + "/progress", "PUT",
                                   dict(page=target-1, offset=0, revision=revision))["revision"]
            adb("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN",
                "-c", "android.intent.category.LAUNCHER", "-f", "0x10200000", "-n",
                "dev.readerrs.app/.MainActivity")
            start = time.monotonic()
            wait_for(lambda: at_page(target), "remote progress on return", seconds=12)
            print("PASS Android foreground page", target, "observed after",
                  round(time.monotonic()-start, 1), "s", flush=True)
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: first_button("打开 "), "back to files")
        print("PASS Android long press, tap to extend selection, details and Back", flush=True)
        tap("后一页")
        wait_for(lambda: on_page(2), "quick next")
        tap("前一页")
        wait_for(lambda: on_page(1), "quick previous")
        print("PASS Android quick paging across 13 pages", flush=True)
        tap("全选结果")
        tap("加标签")
        wait_for(lambda: any("621 项" in n.get("text", "") for n in controls(adb)), "all matches")

        def field():
            return next((node.get("bounds") for node in reversed(controls(adb))
                         if node.get("class") == "android.widget.EditText"), None)
        press(wait_for(field, "tag name"))
        adb("shell", "input", "text", "Weekends")
        tap("＋ 新建标签「Weekends」")
        tap("虚拟文件夹")
        press(wait_for(field, "folder name"))
        adb("shell", "input", "text", "Trips")
        tap("＋ 新建虚拟文件夹「Trips」")
        tap("确定")

        def saved():
            tags = client.call(route(space="tag"))["groups"]
            return next((g for g in tags if g["name"] == "Weekends"), None)

        count = len(books)+len(comics)
        assert wait_for(saved, "tag")["count"] == count
        folders = client.call(route(space="folder"))["groups"]
        assert next(g for g in folders if g["name"] == "Trips")["count"] == count
        tap("标签")
        press(wait_for(field, "find tag"))
        adb("shell", "input", "text", "week")
        wait_for(lambda: any("1 / 1" in n.get("text", "") for n in controls(adb)), "tag match")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap(f"Weekends {count} 项")
        tap("隐藏标签")
        wait_for(lambda: not client.call(route())["total"], "hidden files")
        tap("隐藏区")
        tap("恢复标签 · Weekends")
        wait_for(lambda: client.call(route())["total"] == count, "restored files")
        assert saved()["count"] == count
        print("PASS Android full selection, folder and tag in one save, hide and restore", count, "books and issues")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
