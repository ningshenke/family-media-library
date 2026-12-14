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
        wait_for(lambda: visible("第038话") and visible("漫画选项"), "nearby issues")
        assert not slider() and visible("第036话") and visible("第040话") and not visible("第041话")
        tap_control(adb, "text", "漫画选项")
        wait_for(lambda: visible("切到连读"), "alternate mode in comic options")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible("第038话") and not visible("切到连读"), "Back from options")
        assert client.call(path[38])["revision"] == 1
        tap_control(adb, "text", "选话，共 136 话")
        wait_for(lambda: visible("分话预览"), "directory display control")
        tap_control(adb, "text", "筛选与排序")
        wait_for(lambda: visible("正序 ↑"), "expanded filters")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: not visible("正序 ↑") and visible("定位上次"), "Back dismissed only filters")
        for _ in range(4):
            tap_control(adb, "text", "下一个话数区间")
        wait_for(lambda: visible("121–136"), "visible final range")
        tap_control(adb, "text", "分话预览")
        tap_control(adb, "text", "分话预览")
        tap_control(adb, "text", "定位上次")
        wait_for(lambda: any("第038话" in n.get("text", "") and "上次" in n.get("text", "")
                             for n in controls(adb)), "saved tile after changing range and view")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible("第038话"), "return from full directory")
        assert client.call(path[38])["revision"] == 1 and client.call(path[136])["revision"] == 0
        print("PASS preview toggle, last range, locate and Back in 136-issue directory", flush=True)
        tap_control(adb, "text", "漫画选项")
        tap_control(adb, "text", "每组八话")
        wait_for(slider, "visible issue slider")
        tap_control(adb, "text", "选话")
        wait_for(lambda: not slider() and visible("跳话"), "folded grid keeps jump")
        tap_control(adb, "text", "选话")
        wait_for(slider, "expanded grid")
        # Eight illustrated shortcuts occupy two rows. The accessibility
        # tree also reports the part of the slider behind the bottom rail.
        def bounds(name):
            item = next(n for n in controls(adb) if n.get("text") == name)
            return tuple(map(int, re.findall(r"\d+", item.get("bounds"))))

        rail = bounds("首页")[1]
        if int(re.findall(r"\d+", slider())[3]) >= rail:
            left, top, right, bottom = bounds("第036话")
            x, y = str((left + right) // 2), (top + bottom) // 2
            adb("shell", "input", "swipe", x, str(y), x, str(y - rail // 3), "600")
            wait_for(lambda: int(re.findall(r"\d+", slider())[3]) < rail, "unobscured slider")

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
        wait_for(lambda: visible("第136话"), "remain in final group after boundary swipe")
        assert client.call(path[134])["revision"] == 0
        print("PASS eight-issue grid, slider drag to last group and no accidental open", flush=True)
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
