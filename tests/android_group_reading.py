"""Use a tag to read selected books with Android volume keys."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from group_reading import prepare, setup
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        def locate():
            return next((node.get("bounds") for node in controls(adb)
                         if (node.get("text") or node.get("content-desc") or "").startswith(label)
                         and node.get("enabled") == "true"), None)
        press(wait_for(locate, label))

    def press(bounds):
        x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    login = dict(name="sample", password=secrets.token_hex(12))
    prepare(root)
    with windows_host(root, args.host, setup=True) as (guest, code):
        client, ids, _ = setup(guest, code, login)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, login)
        for label in ("我的", "我的文件", "标签", "小品", "按组连读", "查找起点"):
            tap(label)
        wait_for(lambda: any("选择起始读物" in n.get("text", "") for n in controls(adb)), "picker")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("查找起点")
        tap("2")
        tap("开始连读")

        def showing(index):
            return any(f"第{index}篇短文" in n.get("text", "") for n in controls(adb))

        wait_for(lambda: showing(2), "second book selected before starting")
        assert client.call("/books/"+ids["小记2"])["revision"] > 0
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")
        wait_for(lambda: showing(1), "volume previous")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: showing(2), "volume next")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any(n.get("text") == "按组连读" for n in controls(adb)), "return to tag")
        assert client.call("/books/"+ids["小记3"])["revision"] == 0
        print("PASS Android tag reading, volume keys, untouched third book and system Back", flush=True)
        # Cold launch with no WebView history. Only the server knows the list.
        enter_room(adb, origin)
        for label in ("我的", "我的文件"):
            tap(label)
        # The scroll view can expose a combined name starting with the
        # first button's label. Tap the button itself, not the grid center.
        tap_control(adb, "text", "上次连读", button=True)
        wait_for(lambda: any("第 2 / 3 项" in n.get("text", "") for n in controls(adb)), "list preview")
        tap_control(adb, "text", "接着读", button=True)
        wait_for(lambda: showing(2), "restart on second book")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")
        wait_for(lambda: showing(1), "previous book after cold launch")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any(n.get("text") == "按组连读" for n in controls(adb)), "original tag")
        assert client.call("/books/"+ids["小记3"])["revision"] == 0
        print("PASS cold launch, saved reading list, adjacent item and original tag")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
