"""Exercise touch, volume turns and restart across short chapters on Android."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_joined_chapters import sample
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)

    def visible(label):
        return any(n.get("text") == label for n in controls(adb))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, path = sample(guest, code, login)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)

        def at():
            book = client.call(path)
            return book["page"], book["offset"]

        enter_room(adb, origin)
        sign_in(adb, login)
        for label in ("继续阅读", "排版", "翻页", "章末接读"):
            tap_control(adb, "text", label)
        tap_control(adb, "text", "收起阅读设置")
        wait_for(lambda: visible("排版"), "reader after setting")
        assert client.call(path)["revision"] == 1 and at() == (0, 0)
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: at() > (2, 0), "advanced into third chapter")
        third = at()
        wait_for(lambda: visible("排版"), "third chapter")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")
        wait_for(lambda: at() == (0, 0), "returned to first chapter")
        print("PASS Android volume turn through two chapter breaks and back", flush=True)
        enter_room(adb, origin)
        tap_control(adb, "text", "继续阅读")
        wait_for(lambda: visible("排版"), "reopened reader")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: at() == third, "same screen after process restart")
        print("PASS same screen and position after WebView restart", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
