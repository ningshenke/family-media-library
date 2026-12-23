"""Jump to a chapter and return to the starting point on a disposable Android WebView."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_novel_navigation import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)
    def tap_matching(match, label):
        def find():
            return next((n.get("bounds") for n in controls(adb) if match(n)), None)

        left, top, right, bottom = map(int, re.findall(r"\d+", wait_for(find, label)))
        adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap_control(adb, "text", "继续阅读《青山渡》", button=True)
        tap_matching(lambda n: n.get("text", "").startswith("全书进度 "), "progress")
        tap_control(adb, "text", "章节")
        tap_matching(lambda n: n.get("class") == "android.widget.EditText", "jump field")
        adb("shell", "input", "text", "81")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap_control(adb, "text", "跳转")
        wait_for(lambda: client.call(path)["page"] == 80, "chapter 81")
        print("PASS chapter 81 via the Android WebView keyboard", flush=True)
        tap_control(adb, "text", "回到跳转前")
        wait_for(lambda: client.call(path)["page"] == 162, "chapter 163")
        wait_for(lambda: any("第163章" in n.get("text", "") for n in controls(adb)), "restored chapter")
        saved = client.call(path)
        assert saved["offset"] == 0 and saved["revision"] == 3
        print("PASS return to chapter 163 on screen and on the server", flush=True)
        tap_control(adb, "text", "目录")
        tap_matching(lambda n: n.get("class") == "android.widget.EditText", "chapter filter")
        adb("shell", "input", "text", "243")
        wait_for(lambda: "mInputShown=true" in adb("shell", "dumpsys", "input_method"),
                 "keyboard open for filtered chapter")
        # Tap the result directly, without dismissing the on-screen keyboard.
        tap_matching(lambda n: "第243章" in n.get("text", ""), "filtered chapter")
        wait_for(lambda: client.call(path)["page"] == 242, "filtered chapter 243")
        tap_control(adb, "text", "回到跳转前")
        wait_for(lambda: client.call(path)["page"] == 162, "return from chapter search")
        print("PASS Android direct chapter result tap while editing and return to 163")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
