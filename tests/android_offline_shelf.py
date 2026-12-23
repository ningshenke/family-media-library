"""Check a second page of downloaded books in a signed, disposable Android app."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_group_downloads import bounds
from android_session import enter_room, install_emulator_apk
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 15)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    books = root / "books"
    books.mkdir()
    for i in range(1, 27):
        name = f"青山{i:02d}"
        (books / (name + ".txt")).write_text(f"第一章 {name}\n" + f"山谷中传来{name}的回声。" * 40, "utf8")

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        client.call("/books/scan", "POST")
        data = client.call(ROUTE)
        files = [dict(id=i["id"], kind="books") for i in data["files"]]
        assert len(files) == 26
        change(client, ROUTE, data, op="create", category="folder", name="山行", files=files)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds(adb, "我的书架"), "signed in")
        for label in ("我的", "我的文件", "虚拟文件夹", "山行", "下载本组", "开始下载"):
            tap(label)
        wait_for(lambda: bounds(adb, "分组下载完成"), "download all", 80)
        print("PASS signed APK downloaded 26 books in a virtual folder")
    enter_room(adb, origin, offline=True)
    for label in ("下载排序", "名称排序", "封面网格", "下一页", "列表"):
        tap(label)
    wait_for(lambda: bounds(adb, "打开《青山25》"), "first book on second page")
    tap("打开《青山26》")
    wait_for(lambda: any("青山26" in n.get("text", "") and "第一章" in n.get("text", "")
                         for n in controls(adb)), "last book chapter")
    print("PASS cold app, fixture stopped, sorted grid, second page, list and last chapter heading")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
