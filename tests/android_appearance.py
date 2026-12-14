"""Check Android system changes and the installed offline UI on an emulator."""
import argparse
from io import BytesIO
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import urlsplit

from PIL import Image

from android_comic_release import controls, wait_for
from android_session import enter_room, install_emulator_apk
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)
    old = adb("shell", "cmd", "uimode", "night").split()[-1]
    assert old in ("auto", "yes", "no")

    def bounds(text):
        for n in controls(adb):
            if text in (n.get("text"), n.get("content-desc")):
                box = n.get("bounds")
                if box and box != "[0,0][0,0]":
                    return box

    def tap(text):
        box = wait_for(lambda: bounds(text), text, seconds=12)
        x, y, right, bottom = map(int, re.findall(r"\d+", box))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def verify_surface(dark):
        # Inspect rendered pixels as well as WebView accessibility labels.
        data = subprocess.check_output([args.adb, "-s", args.serial, "exec-out", "screencap", "-p"], timeout=10)
        color = (26, 39, 39) if dark else (255, 255, 255)
        with Image.open(BytesIO(data)) as image:
            total = image.width * image.height
            colors = image.convert("RGB").getcolors(total)
            covered = sum(count for count, pixel in colors if max(abs(a-b) for a, b in zip(pixel, color)) <= 3)
            assert covered > total * .075, (color, covered, total)

    try:
        with windows_host(root, args.host, setup=True) as (guest, _):
            origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
            adb("shell", "cmd", "uimode", "night", "no")
            enter_room(adb, origin)
            wait_for(lambda: bounds("初始化码"), "setup form")
            tap("外观 · 跟随系统")
            wait_for(lambda: bounds("当前跟随系统使用浅色。"), "initial light")
            verify_surface(False)
            adb("shell", "cmd", "uimode", "night", "yes")
            wait_for(lambda: bounds("当前跟随系统使用深色。"), "live system change")
            verify_surface(True)
            tap("浅色")
            wait_for(lambda: bounds("已在本机使用浅色。"), "light override")
            tap("深色")
            wait_for(lambda: bounds("已在本机使用深色。"), "dark override")
            adb("shell", "cmd", "uimode", "night", "no")
            wait_for(lambda: bounds("已在本机使用深色。"), "override survives system change")
            verify_surface(True)
        # Both the server and the first activity are gone.
        enter_room(adb, origin, offline=True)
        tap("外观 · 深色")
        wait_for(lambda: bounds("已在本机使用深色。"), "offline state")
        verify_surface(True)
        tap("跟随系统")
        wait_for(lambda: bounds("当前跟随系统使用浅色。"), "offline system reset")
        verify_surface(False)
        print("PASS live system change, manual preference, offline cold launch without server and reset")
    finally:
        adb("shell", "cmd", "uimode", "night", old)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
