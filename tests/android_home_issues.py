"""Drive the real WebView seek bar on a disposable phone emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(directory, args):
    adb = install_emulator_apk(args)
    prepare(directory, 136)

    def visible(name):
        return any(n.get("text") == name for n in controls(adb))

    def slider():
        return next((n.get("bounds") for n in controls(adb)
                     if n.get("class") == "android.widget.SeekBar"), None)

    with windows_host(directory, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=90)["failed"]
        group, = client.call("/comic-series")
        path = {c["number"]: "/books/" + c["book"] for c in group["chapters"]}
        for i in (1, 16, 38):
            client.call(path[i]+"/progress", "PUT", dict(page=1, revision=0))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        wait_for(lambda: visible("第038话") and visible("分组"), "nearby issues")
        assert not slider() and visible("第036话") and visible("第040话") and not visible("第041话")
        tap_control(adb, "text", "分组")
        wait_for(slider, "visible issue slider")
        tap_control(adb, "text", "选话")
        wait_for(lambda: not slider() and visible("跳话"), "folded grid keeps jump")
        tap_control(adb, "text", "选话")
        wait_for(slider, "expanded grid")

        def swipe_group(number, direction):
            label = f"第{number:03}话"
            tile = next(n for n in controls(adb) if n.get("text") == label)
            left, top, right, bottom = map(int, re.findall(r"\d+", tile.get("bounds")))
            x, y = (left + right) // 2, str((top + bottom) // 2)
            adb("shell", "input", "swipe", str(x), y, str(x + direction * (right - left)), y, "350")

        swipe_group(38, -1)
        wait_for(lambda: visible("第046话"), "next group by swipe")
        swipe_group(46, 1)
        wait_for(lambda: visible("第038话"), "previous group by swipe")
        assert client.call(path[38])["revision"] == 1 and client.call(path[46])["revision"] == 0
        x1, y1, x2, y2 = map(int, re.findall(r"\d+", wait_for(slider, "visible issue slider")))
        y = str((y1+y2)//2)
        adb("shell", "input", "swipe", str(x1+(x2-x1)//4), y, str(x2-1), y, "850")
        wait_for(lambda: visible("第136话"), "last issue after horizontal drag")
        swipe_group(134, -1)
        assert visible("第136话") and client.call(path[134])["revision"] == 0
        assert client.call(path[38])["revision"] == 1 and client.call(path[136])["revision"] == 0
        tap_control(adb, "text", "回到本话")
        wait_for(lambda: visible("第037话"), "restore active group")
        tap_control(adb, "text", "第037话")
        wait_for(lambda: client.call(path[37])["revision"] > 0, "open issue after seeking")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(slider, "return to home")
        assert client.call(path[38])["page"] == 1 and client.call(path[38])["revision"] == 1
        print("PASS WebView collapse, swipe groups, end stop, slider, return, Back and preserved position")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
