"""Use only an explicitly selected disposable emulator and synthetic books."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_group_downloads import bounds
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)

    def visible(label):
        return any(n.get("text") == label for n in controls(adb))

    def touch(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 15)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    prepare(root, 15, with_directory=True)
    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert not admin.call("/books/scan", "POST")["failed"]
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("选话，共 15 话"), "online single-series home")
        tap_control(adb, "content-desc", "下载漫画")
        touch("整套全选")
        touch("下载所选")
        wait_for(lambda: visible("漫画已下载 16 项。"), "downloaded series", 85)
        print("PASS signed APK downloaded 15 issues and the cover", flush=True)

    enter_room(adb, origin, offline=True)
    touch("逐话管理")
    wait_for(lambda: bounds(adb, "16 项（含封面）"), "cover counted separately")
    touch("下一页")
    wait_for(lambda: any("第012话" in n.get("text", "") for n in controls(adb)), "second page")

    def issue_query():
        for n in controls(adb):
            if n.get("class") == "android.widget.EditText":
                x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
                if right > x and bottom > y:
                    return x, y, right, bottom

    x, y, right, bottom = wait_for(issue_query, "visible issue query")
    adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))
    adb("shell", "input", "text", "12-14")
    wait_for(lambda: bounds(adb, "3 话 ·"), "range on cold offline start")
    if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
    touch("同步")
    wait_for(lambda: bounds(adb, "3 话 ·"), "range after offline sync")
    touch("批量移除")
    wait_for(lambda: bounds(adb, "移除本机分话"), "review")
    touch("全选本组")
    wait_for(lambda: bounds(adb, "已选 3 项"), "only matching downloads")
    touch("关闭")
    wait_for(lambda: bounds(adb, "3 话 ·"), "filter restored on cancel")
    print("PASS cold APK with stopped server, next page, 12-14, select three, cancel")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
