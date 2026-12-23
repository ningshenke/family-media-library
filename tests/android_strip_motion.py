"""Use a disposable Android device to check motion, backgrounding, volume and Back."""
import argparse
from pathlib import Path
import secrets
import tempfile
import time
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_strip_motion import prepare, seed


def exercise(root, args):
    adb = install_emulator_apk(args)
    prepare(root)

    def tap(label):
        tap_control(adb, "text", label, button=True)

    def visible(label):
        return any(n.get("text") == label for n in controls(adb))

    def key(code):
        adb("shell", "input", "keyevent", "KEYCODE_" + code)

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, paths = seed(guest, code, account)

        def position():
            item = client.call(paths[0])
            return item["page"], item["imageY"], item["revision"]

        def lit():
            state = adb("shell", "dumpsys", "window")
            return any("mHoldScreenWindow=Window{" in line and "dev.readerrs.app.ReadingActivity" in line
                       for line in state.splitlines())

        def start():
            tap("自动滚动")
            tap("开始滚动")
            wait_for(lit, "reader window holds the display")

        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        wait_for(lambda: visible("漫画选项") and visible("继续阅读"), "comic resume card")
        tap("继续阅读")
        wait_for(lambda: visible("单页"), "open strip")
        tap("自动滚动")
        key("BACK")
        wait_for(lambda: visible("单页") and not visible("开始滚动"), "dismiss only settings")
        assert position() == (0, 200, 1) and not lit()
        start()
        wait_for(lambda: position()[2] > 1, "checkpoint without pausing")
        key("VOLUME_DOWN")
        wait_for(lambda: visible("单页"), "volume pauses motion")
        assert not lit()
        paused = position()
        assert paused[0] == 0 and 800 < paused[1] < 7500, paused
        time.sleep(1)
        assert position() == paused
        start()
        time.sleep(1.8)
        key("BACK")
        wait_for(lambda: visible("单页"), "Back pauses without leaving")
        assert not lit()
        after = position()
        assert after[:2] > paused[:2]
        start()
        time.sleep(1.6)
        key("HOME")
        wait_for(lambda: position()[2] > after[2], "background checkpoint")
        assert not lit()
        hidden = position()
        time.sleep(5.8)
        assert position() == hidden
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        # The cold-start home can show its generic resume button before
        # the series card has replaced it and finished laying out.
        wait_for(lambda: visible("漫画选项") and visible("继续阅读"), "comic resume card")
        tap("继续阅读")
        wait_for(lambda: visible("单页"), "cold start returns to manual")
        time.sleep(5.8)
        assert position() == hidden
        assert not lit() and all(client.call(p)["revision"] == 0 for p in paths[1:])
        print("PASS Android automatic scrolling, screen hold/release, volume, nested Back, Home checkpoint and manual cold resume")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
