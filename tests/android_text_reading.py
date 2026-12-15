"""Verify physical key dispatch in the signed client on a disposable emulator."""
import argparse
from io import BytesIO
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
import time
from urllib.parse import urlsplit

from PIL import Image

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(directory, args):
    adb = install_emulator_apk(args)

    def tap(text):
        tap_control(adb, "text", text)

    def visible(text):
        return any(n.get("text") == text for n in controls(adb))

    def key(name):
        adb("shell", "input", "keyevent", "KEYCODE_" + name)

    def bars(dark):
        # Portrait API 35, sample the empty area outside the WebView at both ends.
        data = subprocess.check_output([args.adb, "-s", args.serial, "exec-out", "screencap", "-p"], timeout=15)
        with Image.open(BytesIO(data)) as screen:
            colors = [screen.getpixel((screen.width // 12, y))[:3] for y in (7, screen.height - 7)]
            # Check that the three Android navigation buttons also changed contrast.
            low, high = screen.crop((0, screen.height - 100, screen.width, screen.height)).getextrema()[0]
            assert high - low > 95, (low, high)
        if dark:
            assert max(colors[0]) < 80 and max(colors[1]) < 190, colors
        else:
            assert all(min(rgb) > 200 for rgb in colors), colors

    with windows_host(directory, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, account)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("查看完整书架"), "home shelf")
        tap("打开《山海夜航》")
        wait_for(lambda: visible("排版"), "text toolbar")
        key("VOLUME_DOWN")
        wait_for(lambda: client.call(path)["offset"] > 0, "first screen saved")
        saved = client.call(path)
        assert saved["page"] == 0
        tap("排版")
        tap("夜读")
        tap("黑体")
        tap("间距与缩进")
        tap("缩进两字")
        tap("保存为常用排版")
        tap("夜读 深色 · 黑体 · 20 号 · 行距 1.85")
        tap("保存为「夜读」")
        wait_for(lambda: client.call("/me/reading-presets")["items"], "personal layout saved")
        item, = client.call("/me/reading-presets")["items"]
        assert item["slot"] == "night" and item["layout"]["indent"] == 2
        tap("日间")
        time.sleep(.5)
        bars(dark=False)
        tap("夜读")
        time.sleep(.5)
        bars(dark=True)
        print("PASS Android personal night layout saved and reapplied", flush=True)
        key("VOLUME_DOWN")
        time.sleep(.7)
        assert client.call(path)["revision"] == saved["revision"]
        bars(dark=True)
        key("BACK")
        wait_for(lambda: visible("目录") and not visible("夜读"), "dismiss typesetting only")
        key("VOLUME_UP")
        wait_for(lambda: client.call(path)["offset"] < saved["offset"], "reverse screen")
        print("PASS Android volume advances within page 1, settings block navigation, Back and reverse", flush=True)
        tap("目录")
        tap("正序")
        wait_for(lambda: visible("倒序"), "chapter order")
        tap("当前章")
        tap("第2章　渡月")
        wait_for(lambda: client.call(path)["page"] > 0, "chapter selection")
        page = client.call(path)["page"]
        tap("排版")
        tap("翻页")
        tap("左手")
        tap("普通阅读也能点按两侧翻页")
        tap("专注阅读")
        def focus_visible():
            labels = [n.get("text") or "" for n in controls(adb)]
            return any("渡月" in name and "第0行" in name for name in labels) and "排版" not in labels

        wait_for(focus_visible, "second chapter without the toolbar")
        sizes = re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))
        width, height = map(int, sizes[-1])
        adb("shell", "input", "tap", str(width // 7), str(height // 2))
        wait_for(lambda: client.call(path)["offset"] > 0, "left side advances in focus")
        advanced = client.call(path)
        assert advanced["page"] == page
        enter_room(adb, origin)
        tap("继续阅读")
        wait_for(lambda: visible("排版"), "process restart")
        assert client.call(path)["page"] == page
        adb("shell", "input", "tap", str(width * 6 // 7), str(height // 2))
        wait_for(lambda: client.call(path)["offset"] < advanced["offset"], "restored right edge reverses")
        print("PASS Android left-hand mode, focus tap and normal tap after restart", flush=True)
        tap("排版")
        wait_for(lambda: visible("夜读"), "reopened menu")
        bars(dark=True)
        key("BACK")
        tap("排版")
        tap("翻页")
        tap("滚动连读")
        key("BACK")
        wait_for(lambda: visible("目录") and not visible("滚动连读"), "return to text")
        for _ in range(10):
            adb("shell", "input", "swipe", str(width // 2), str(height * 3 // 4),
                str(width // 2), str(height // 5), "460")
            time.sleep(.55)
            if client.call(path)["page"] != page:
                break
        time.sleep(.7)
        crossed = client.call(path)
        assert crossed["page"] == page + 1, (page, crossed["page"], crossed["offset"])
        enter_room(adb, origin)
        tap("继续阅读")
        wait_for(lambda: visible("排版"), "resume after scroll continuation")
        assert client.call(path)["revision"] == crossed["revision"]
        print("PASS Android vertical swipe crossed one page and reopened without another position write", flush=True)
        for _ in range(10):
            adb("shell", "input", "swipe", str(width // 2), str(height // 4),
                str(width // 2), str(height * 3 // 4), "460")
            time.sleep(.55)
            if client.call(path)["page"] != crossed["page"]:
                break
        time.sleep(.7)
        returned = client.call(path)
        assert returned["page"] == page and returned["offset"] > 0, (page, returned["page"], returned["offset"])
        enter_room(adb, origin)
        tap("继续阅读")
        wait_for(lambda: visible("排版"), "resume after scrolling back")
        assert client.call(path)["revision"] == returned["revision"]
        print("PASS Android reverse swipe restored the previous page and kept the position on restart", flush=True)
        # The page header is above the viewport after a turn. Use the dock shortcut.
        tap("目录")
        tap("返回书房")
        wait_for(lambda: visible("查看完整书架"), "return to shelf")
        bars(dark=False)
        print("PASS named chapter, continued reading and night mode across process restart, light shelf")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
