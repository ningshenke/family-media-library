"""Browse the book gallery and manage comic issues in the signed APK on a disposable portrait emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from windows_books import prepare, seed
from windows_comic_upgrade import windows_host


def exercise(root, args):
    prepare(root)
    adb = install_emulator_apk(args)

    def bounds(label):
        for n in controls(adb):
            if (n.get("text") or n.get("content-desc") or "").startswith(label):
                x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
                if right > x and bottom > y:
                    return x, y, right, bottom

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(label), label, 16)
        if label.endswith("的更多操作") and bottom >= bounds("书房导航")[1]:
            adb("shell", "input", "swipe", "480", "1630", "480", "1030", "330")
            time.sleep(.6)
            x, y, right, bottom = wait_for(lambda: bounds(label), label)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        admin, _, group, _ = seed(root, guest, code, account)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        progress = "第 5 话 · 第 2 / 3 页，全套进度"
        tap(progress)
        wait_for(lambda: bounds("全套第 13 / 119 页"), "series progress")
        tap(progress)
        tap("选话，共 40 话")
        wait_for(lambda: bounds("单页") and bounds("连读"), "reading mode choices")
        tap("关闭选话")
        tap("书库")
        tap("整理书库")
        wait_for(lambda: bounds("按目录浏览"), "library tools")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: bounds("整理书库") and not bounds("按目录浏览"), "close library tools")
        tap("整理书库")
        tap("按目录浏览")
        tap("打开目录")
        wait_for(lambda: bounds("上一级"), "subdirectory")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: bounds("书库根目录"), "back to root")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: bounds("整理书库"), "back to gallery")
        print("PASS Android menu dismissal and nested directory Back", flush=True)
        tap("在读")
        wait_for(lambda: bounds("1 部"), "in progress works")
        wait_for(lambda: bounds("分话目录"), "full series directory")
        tap("25–40 话")
        wait_for(lambda: bounds("第040话"), "last range")
        tap("定位上次")
        wait_for(lambda: bounds("第005话，"), "located current issue")
        x, y, right, bottom = wait_for(lambda: bounds("打开《云海行舟》"), "book cover")
        middle = [str((x+right)//2), str((y+bottom)//2)]
        adb("shell", "input", "swipe", *middle, *middle, "720")
        wait_for(lambda: bounds("关闭作品详情"), "long press opens details")
        tap("关闭作品详情")
        wait_for(lambda: bounds("分话目录"), "dismiss details without reading")
        tap("漫画")
        wait_for(lambda: bounds("1 部") and bounds("分话目录"), "in-progress comics")
        tap("在读")
        wait_for(lambda: bounds("4 部"), "grouped titles")
        tap("云海行舟，漏读 3 话")
        wait_for(lambda: bounds("漏读 3") and bounds("返回全部"), "earlier unread issues from the cover")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: bounds("云海行舟，漏读 3 话"), "back to gallery without reading")
        assert admin.call("/books/" + group[5]["book"])["imageY"] == 3750
        assert all(admin.call("/books/" + group[n]["book"])["revision"] == 0 for n in (1, 2, 3))
        tap("切换到列表")
        tap("云海行舟的更多操作")
        tap("整套入架")
        expected = {c["book"] for c in group}
        wait_for(lambda: expected <= {b["id"] for b in admin.call("/books") if b["onShelf"]}, "series added")
        tap("打开《云海行舟》")
        wait_for(lambda: bounds("全部章节"), "issue browser")
        tap("继续阅读")
        wait_for(lambda: bounds("单页"), "strip mode")
        wait_for(lambda: bounds("第005话"), "saved issue")
        print("PASS Android long press, in-progress library, shelf position, comic filter, list, series details, add all and resume")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
