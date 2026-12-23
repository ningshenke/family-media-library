"""Check one-handed text formatting on the installed Android package."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_focus_quick import sample


def exercise(root, args):
    adb = install_emulator_apk(args)
    width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])

    def labels():
        return {n.get("text") for n in controls(adb)}

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, path = sample(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap_control(adb, "text", "继续阅读")
        tap_control(adb, "text", "排版")
        tap_control(adb, "text", "专注阅读")

        def clear_text():
            names = labels()
            return any("灯影" in t for t in names) and not names.intersection({"排版", "退出专注"})

        wait_for(clear_text, "unobstructed text")
        adb("shell", "input", "tap", str(width//2), str(height//2))
        wait_for(lambda: {"退出专注", "夜间"}.issubset(labels()), "focus toolbar")
        tap_control(adb, "text", "夜间")
        tap_control(adb, "text", "增大字号")
        wait_for(lambda: {"日间", "20"}.issubset(labels()), "night and new size")
        tap_control(adb, "text", "日间")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap_control(adb, "text", "排版")
        wait_for(lambda: {"正文字号", "专注阅读"}.issubset(labels()), "normal typesetting")
        tap_control(adb, "text", "减小字号")
        tap_control(adb, "text", "专注阅读")
        wait_for(clear_text, "focus from normal typesetting")
        adb("shell", "input", "tap", str(width//2), str(height//2))
        wait_for(lambda: {"夜间", "19"}.issubset(labels()), "shared font and light paper")
        assert client.call(path)["revision"] == 1
        print("PASS Android clear text, center tap, night, size, system Back and unchanged progress", flush=True)

        for label in ("排版", "翻页", "打开小说时自动专注"):
            tap_control(adb, "text", label)
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap_control(adb, "text", "返回书房")
        tap_control(adb, "text", "继续阅读")
        wait_for(clear_text, "reopen directly in focus")
        adb("shell", "input", "tap", str(width//2), str(height//2))
        wait_for(lambda: {"退出专注", "返回书房"}.issubset(labels()), "focus navigation")
        assert client.call(path)["revision"] == 1
        print("PASS Android direct resume in focus without changing the saved line", flush=True)

        def anchor():
            state = client.call(path)
            return state["page"], state["offset"]

        def turn(label):
            revision = client.call(path)["revision"]
            if label.startswith("KEYCODE_"):
                adb("shell", "input", "keyevent", label)
            else:
                tap_control(adb, "text", label)
            wait_for(lambda: client.call(path)["revision"] > revision, label)
            wait_for(clear_text, "full page after " + label)
            return anchor()

        origin = anchor()
        forward = turn("下一屏")
        assert forward > origin
        assert turn("KEYCODE_VOLUME_UP") == origin
        assert turn("KEYCODE_VOLUME_DOWN") == forward
        adb("shell", "input", "tap", str(width//2), str(height//2))
        assert turn("上一屏") == origin
        print("PASS Android focus arrows and native volume keys agree on both page starts", flush=True)
        adb("shell", "input", "tap", str(width//2), str(height//2))
        before_timer = client.call(path)["revision"]

        # Start from the focus tray. A native volume key bypasses DOM keydown.
        for label in ("排版", "翻页", "自动翻屏", "开始翻屏"):
            tap_control(adb, "text", label)
        wait_for(clear_text, "timer closed the tray")
        wait_for(lambda: client.call(path)["revision"] > before_timer, "timed turn", seconds=35)
        first = client.call(path)
        assert first["page"] > 0 or first["offset"] > 0
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")
        wait_for(lambda: client.call(path)["revision"] > first["revision"], "manual volume turn")
        stopped = client.call(path)
        time.sleep(21)
        assert client.call(path)["revision"] == stopped["revision"]
        print("PASS focused timed reading, volume key cancels the next screen and keeps the manual position")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
