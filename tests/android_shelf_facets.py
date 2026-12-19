"""Use the installed app to filter a large personal shelf by series and author."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from shelf_facets import prepare, setup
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
    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base
        setup(client, books)
        path = "/books/" + books[61][0]
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        tap("打开我的书架")
        tap("筛选与排序")
        tap("选择分组")
        wait_for(lambda: text("19996 个分组"), "groups on shelf")
        tap("下一页")
        wait_for(lambda: text("2 / 500"), "second group page")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("选择作者")
        wait_for(lambda: text("9998 位作者"), "authors on shelf")
        tap_control(adb, "class", "android.widget.EditText")
        adb("shell", "input", "text", "9999")
        wait_for(lambda: text("共 1 位作者"), "exact author search")
        if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("作者 9999")
        wait_for(lambda: text("合成藏书 000061"), "selected author")
        tap("筛选与排序")
        tap("选择分组")
        tap("系列")
        tap_control(adb, "class", "android.widget.EditText")
        adb("shell", "input", "text", "9999")
        wait_for(lambda: text("共 1 个分组"), "one series")
        if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("系列 主题 9999")
        wait_for(lambda: text("合成藏书 000061") and text("清除 2 项"), "combined conditions")
        tap("合成藏书 000061")
        wait_for(lambda: client.call(path)["revision"] > 0, "read matching book")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: text("清除 2 项") and text("合成藏书 000061"), "return to filtered shelf")
        print("PASS installed APK, shelf groups, second page, Back, author and series, reading and return")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), parser.parse_args())
