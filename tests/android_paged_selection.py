"""Use the installed app to select and review a complete shelf without changing membership."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from shelf_volumes import prepare
from paged_selection import shelf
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
    prepare(root)
    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        tap("打开我的书架")
        wait_for(lambda: text("10000 部"), "shelf total", 25)
        tap("更多书籍操作")
        tap("批量移出")
        tap("全选结果")
        tap("核对已选 10002 项")
        wait_for(lambda: text("保留 10002 / 10002 项"), "full draft")
        tap_control(adb, "class", "android.widget.EditText")
        adb("shell", "input", "text", "000061")
        wait_for(lambda: text("合成藏书 000061"), "find one selected file")
        if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("取消勾选")
        wait_for(lambda: text("保留 10001 / 10002 项"), "one exception")
        tap("确定")
        tap("核对已选 10001 项")
        wait_for(lambda: text("保留 10001 / 10001 项"), "persisted draft")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: text("核对已选 10001 项"), "Back returns to selection")
        tap("取消")
        wait_for(lambda: text("10000 部"), "cancel without changing shelf")
        assert len(shelf(client)) == 10002
        print("PASS installed APK, select all, search review, single exception, Back and cancel")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), parser.parse_args())
