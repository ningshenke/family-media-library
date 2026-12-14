"""Exercise the in-reader directory on a disposable Android WebView."""
import argparse
from pathlib import Path
import secrets
import re
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)
    prepare(root, 36)

    def labels():
        return {n.get("text") for n in controls(adb)}

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=90)["failed"]
        chapters = client.call("/comic-series")[0]["chapters"]
        path = "/books/" + chapters[6]["book"]
        client.call(path + "/progress", "PUT", dict(page=1, revision=0))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap_control(adb, "text", "继续阅读")

        def reading():
            return {"第006话", "2 / 3"} <= labels()

        wait_for(reading, "saved page")
        tap_control(adb, "text", "第006话")
        heading = wait_for(lambda: next((n.get("bounds") for n in controls(adb)
                                        if "第 6 话 · 第 2 / 3 页" in n.get("text", "")), None), "current page in header")
        left, top, right, bottom = map(int, re.findall(r"\d+", heading))
        x, y = str((left + right) // 2), (top + bottom) // 2
        adb("shell", "input", "swipe", x, str(y), x, str(y + 320), "380")
        wait_for(reading, "pull down to dismiss")
        tap_control(adb, "text", "第006话")
        wait_for(lambda: "定位本话" in labels(), "directory")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(reading, "Android Back stays in reader")
        assert client.call(path)["page"] == 1
        tap_control(adb, "text", "第006话")
        tap_control(adb, "class", "android.widget.EditText")
        adb("shell", "input", "text", "32")
        tap_control(adb, "text", "打开", button=True)
        wait_for(lambda: {"第032话", "1 / 3"} <= labels(), "jump to another range")
        assert client.call(path)["page"] == 1
        print("PASS Android page, dismiss by swipe, system Back, numeric jump and retained checkpoint")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
