"""Exercise touch, volume turns and restart across short chapters on Android."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlencode, urlsplit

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
        tap_control(adb, "text", "继续阅读")
        wait_for(lambda: visible("排版"), "reader with default settings")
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

        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")
        wait_for(lambda: at() == (0, 0), "return before changing type")
        if args.resize:
            original = adb("shell", "wm", "size")
            if "Override" in original or adb("shell", "getprop", "ro.kernel.qemu") != "1":
                raise ValueError("Use an emulator with its original screen size")
            width, height = map(int, re.search(r"(\d+)x(\d+)", original).groups())

            def toolbar():
                for n in controls(adb):
                    if n.get("text") == "排版":
                        return int(re.findall(r"\d+", n.get("bounds"))[1])

            full = wait_for(toolbar, "initial dock")
            revision = client.call(path)["revision"]
            try:
                adb("shell", "wm", "size", f"{width}x{height - 330}")
                wait_for(lambda: 0 < (toolbar() or 0) < full - 200, "shorter dock")
                assert client.call(path)["revision"] == revision and at() == (0, 0)
                adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
                wait_for(lambda: at() > (0, 0), "turn on short screen")
                short = at()
                assert short < third
                wait_for(toolbar, "shorter screen drawn")
                adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")
                wait_for(lambda: at() == (0, 0), "reverse short screen")
            finally:
                adb("shell", "wm", "size", "reset")
            wait_for(lambda: toolbar() == full, "original dock")
            assert client.call(path)["revision"] == revision + 2
            adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
            wait_for(lambda: at() == third, "restored screen break")
            wait_for(toolbar, "original screen drawn")
            adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")
            wait_for(lambda: at() == (0, 0), "reverse restored screen")
            print("PASS joined first unread character, original and shorter", third, short, flush=True)
        tap_control(adb, "text", "排版")
        # Use the accessibility label to operate the actual range control.
        def set_size(large):
            slider = next(n for n in controls(adb) if n.get("class") == "android.widget.SeekBar")
            x, y, right, bottom = map(int, re.findall(r"\d+", slider.get("bounds")))
            adb("shell", "input", "tap", str(right - 2 if large else x + 2), str((y + bottom)//2))
            # Android exposes the output as “字号”. At each range limit
            # only the button in that direction should be disabled.
            end, other = ("增大字号", "减小字号") if large else ("减小字号", "增大字号")

            def reached_limit():
                buttons = {n.get("text"): n.get("enabled") for n in controls(adb)}
                return buttons.get(end) == "false" and buttons.get(other) == "true"

            wait_for(reached_limit, "font size applied")

        set_size(True)
        tap_control(adb, "text", "宽松")
        tap_control(adb, "text", "收起阅读设置")
        wait_for(lambda: visible("排版"), "large type")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: at() != (0, 0), "large type turn")
        large = at()
        assert large < third
        wait_for(lambda: visible("排版"), "large text rendered")
        saved = client.call(path)["revision"]
        tap_control(adb, "text", "排版")
        set_size(False)
        tap_control(adb, "text", "紧凑")
        tap_control(adb, "text", "收起阅读设置")
        wait_for(lambda: visible("排版"), "compact type")
        assert at() == large and client.call(path)["revision"] == saved
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: at() > third, "small type continued past original screen")
        print("PASS volume turn fits less in large type, shrinking preserves saved character", flush=True)

        if args.resize:
            # A tall display and small type expose the old fixed page limit.
            text = "\n".join(f"第{i}章 夏\n小荷。" for i in range(1, 75))
            path = "/books/" + client.call("/books?" + urlencode({"name": "莲塘.txt"}), "POST", text.encode())["id"]
            client.call(path + "/shelf", "PUT", dict(on=True), 204)
            client.call(path + "/progress", "PUT", dict(page=0, offset=0, revision=0))
            enter_room(adb, origin)
            wait_for(lambda: visible("莲塘"), "new short chapters on home")
            tap_control(adb, "text", "继续阅读")
            wait_for(toolbar, "short chapters dock")
            try:
                adb("shell", "wm", "size", f"{width}x{height + 1000}")
                wait_for(lambda: (toolbar() or 0) > full + 800, "taller dock")
                wait_for(lambda: any("第14章" in n.get("text", "") for n in controls(adb)), "fourteenth title")
                assert at() == (0, 0)
                adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
                wait_for(lambda: at()[0] >= 14, "turn past thirteenth chapter")
                target = at()
                assert target[1] == 0
                wait_for(toolbar, "tall screen turned")
                adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")
                wait_for(lambda: at() == (0, 0), "back to first chapter")
                print("PASS tall screen first unread chapter and reverse", target, flush=True)
            finally:
                adb("shell", "wm", "size", "reset")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--resize", action="store_true", help="Shorten a disposable phone emulator")
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
