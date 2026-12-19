"""Use the installed app to select a work outside the first two personal shelf pages."""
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
        path = "/books/" + books[61][0]
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        tap("打开我的书架")
        wait_for(lambda: text("10000 部"), "shelf total", 25)
        tap("下一页")
        wait_for(lambda: text("合成藏书 009927"), "second work page")
        # The empty search box is the first editable control, before the page number.
        tap_control(adb, "class", "android.widget.EditText")
        adb("shell", "input", "text", "000061")
        wait_for(lambda: text("合成藏书 000061"), "search outside the current page")
        if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("合成藏书 000061")
        wait_for(lambda: client.call(path)["revision"] > 0, "opened the selected book")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: text("1 部") and text("合成藏书 000061"), "back to filtered shelf")
        print("PASS installed APK, personal shelf, second page, search, reading position and filtered return")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), parser.parse_args())
