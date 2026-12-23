"""Test swipe distance against the Android volume key on a disposable emulator."""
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
from windows_text_reading import prepare


def exercise(directory, args):
    adb = install_emulator_apk(args)

    def tap(label):
        tap_control(adb, "text", label)

    def view(landscape=False):
        nodes = controls(adb)
        if not any(n.get("text") == "排版" for n in nodes):
            return None
        for node in nodes:
            if node.get("class") == "android.webkit.WebView":
                x, y, right, bottom = map(int, re.findall(r"\d+", node.get("bounds")))
                if (right-x > bottom-y) == landscape:
                    return (x+right)//2, y+(bottom-y)//4, y+2*(bottom-y)//3

    def swipe(frame, forward):
        x, top, bottom = frame
        start, end = (bottom, top) if forward else (top, bottom)
        adb("shell", "input", "swipe", str(x), str(start), str(x), str(end), "260")

    with windows_host(directory, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, account)
        client.call(path+"/progress", "PUT", dict(page=0, offset=0, revision=0))

        def point():
            state = client.call(path)
            return state["page"], state["offset"]

        start = point()
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        tap("继续阅读")
        wait_for(view, "portrait text")
        tap("排版")
        tap("翻页")
        tap("上下滑整屏翻页")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        frame = wait_for(view, "return to text")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: point() > start, "volume key target")
        target = point()
        swipe(frame, False)
        wait_for(lambda: point() == start, "downward swipe back")
        swipe(frame, True)
        wait_for(lambda: point() == target, "upward swipe matches volume key")
        time.sleep(1)
        assert point() == target
        print("PASS one touchscreen swipe matches the volume key in both directions", flush=True)
        enter_room(adb, origin)
        tap("继续阅读")
        frame = wait_for(view, "reader resumed")
        swipe(frame, False)
        wait_for(lambda: point() == start, "restored vertical mode")
        try:
            adb("shell", "wm", "user-rotation", "lock", "1")
            landscape = wait_for(lambda: view(True), "landscape reader")
            assert point() == start
            swipe(landscape, True)
            wait_for(lambda: point() > start, "landscape swipe")
            rotated = point()
            swipe(landscape, False)
            wait_for(lambda: point() == start, "landscape reverse")
            adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
            wait_for(lambda: point() == rotated, "volume key in landscape")
        finally:
            adb("shell", "wm", "user-rotation", "free")
        print("PASS force-stop, reopen, rotate and match volume key after reflow")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), parser.parse_args())
