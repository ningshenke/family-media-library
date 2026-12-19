"""Exercise an isolated chapter opening and volume turn on Android."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_chapter_opening import sample
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)
    width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])

    def visible(label):
        return any(n.get("text") == label for n in controls(adb))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, path = sample(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap_control(adb, "text", "继续阅读")
        wait_for(lambda: visible("进入正文"), "opening action")
        assert client.call(path)["revision"] == 1
        for label in ("排版", "专注阅读"):
            tap_control(adb, "text", label)
        wait_for(lambda: visible("进入正文") and not visible("排版"), "focused preview")
        adb("shell", "input", "tap", str(width//2), str(height//2))
        wait_for(lambda: visible("退出专注"), "center tap on the body preview")
        assert client.call(path)["revision"] == 1
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: not visible("退出专注"), "closed focus tray")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")

        def advanced():
            current = client.call(path)
            return current["page"] == 1 and current["offset"] > 0

        wait_for(advanced, "volume key moved into the opening passage")
        assert not visible("进入正文")
        first = client.call(path)
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: client.call(path)["page"] > first["page"], "turn across a storage page")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")

        def returned():
            saved = client.call(path)
            return (saved["page"], saved["offset"]) == (first["page"], first["offset"])

        wait_for(returned, "reverse volume turn restored the first visible character")
        print("PASS Android heading preview, focus tray, volume turns and exact return")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
