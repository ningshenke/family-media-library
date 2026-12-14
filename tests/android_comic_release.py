"""Use a dedicated portrait emulator. No WebView debugging or real library needed."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlsplit
from xml.etree import ElementTree

from android_session import enter_room, install_emulator_apk, tap_control
from comic_series import pdf
from notebook import Client
from windows_comic_upgrade import windows_host


def wait_for(observe, label, seconds=25):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        result = observe()
        if result:
            return result
        time.sleep(.25)
    raise RuntimeError("Timed out waiting for " + label)


def controls(adb):
    text = adb("exec-out", "uiautomator", "dump", "/dev/tty")
    start, end = text.find("<hierarchy"), text.rfind("</hierarchy>")
    if start < 0 or end < 0:
        return []
    tree = ElementTree.fromstring(text[start:end+len("</hierarchy>")])
    return [n for n in tree.iter("node") if n.get("package") == "dev.readerrs.app"]


def sign_in(adb, account):
    def login():
        nodes = controls(adb)
        fields = [n for n in nodes if n.get("class") == "android.widget.EditText"]
        if len(fields) == 2 and any(n.get("text") == "登录" for n in nodes):
            return fields[0].get("bounds")

    left, top, right, bottom = map(int, re.findall(r"\d+", wait_for(login, "login form")))
    adb("shell", "input", "tap", str((left+right)//2), str((top+bottom)//2))
    # These are disposable, alphanumeric fixture values generated below.
    adb("shell", "input", "text", account["name"])
    adb("shell", "input", "keyevent", "KEYCODE_TAB")
    adb("shell", "input", "text", account["password"])
    adb("shell", "input", "keyevent", "KEYCODE_ENTER")


def focus_back(adb, point, label):
    def visible():
        return any(n.get("text") == label for n in controls(adb))

    def hidden():
        nodes = controls(adb)
        return any(n.get("class") == "android.webkit.WebView" for n in nodes) and all(
            n.get("text") != label for n in nodes)

    wait_for(visible, "toolbar before focus")
    adb("shell", "input", "tap", *point)
    time.sleep(.5)
    wait_for(hidden, "tap hides " + label)
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(visible, "Back restores " + label)
    print("PASS Android tap and Back, restored " + label, flush=True)


def exercise(root, args):
    adb = install_emulator_apk(args)
    folder = root / "books" / "山水记"
    folder.mkdir(parents=True)
    for i in range(1, 4):
        (folder / f"第{i:03}话.pdf").write_bytes(pdf(i / 5))
    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert client.call("/books/scan", "POST")["failed"] == 0
        series, = client.call("/comic-series")
        paths = ["/books/"+item["book"] for item in series["chapters"]]
        client.call(paths[0]+"/progress", "PUT", dict(page=0, imageY=2000, revision=0))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)

        def visible(text):
            return any(n.get("text") == text for n in controls(adb))

        def position(index):
            detail = client.call(paths[index])
            return detail["page"], detail["imageY"], detail["revision"]

        tap_control(adb, "text", "选话，共 3 话")
        wait_for(lambda: visible("全部章节"), "home directory")
        tap_control(adb, "text", "筛选与排序")
        tap_control(adb, "text", "正序 ↑")
        tap_control(adb, "text", "筛选与排序")
        wait_for(lambda: visible("倒序 ↓"), "reverse order")
        tap_control(adb, "text", "筛选与排序")
        tap_control(adb, "text", "继续阅读")
        wait_for(lambda: visible("单页"), "continuous reader")
        tap_control(adb, "text", "跳到指定页，当前第 1 页")
        wait_for(lambda: visible("跳到指定页"), "page number entry")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        for _ in range(2):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            if not visible("跳到指定页"):
                break
        wait_for(lambda: visible("单页") and not visible("跳到指定页"), "dismiss number entry only")
        assert position(0) == (0, 2000, 1)
        print("PASS Android strip number dialog, volume key guard and Back", flush=True)
        tap_control(adb, "text", "缩放画面，当前 100%")
        tap_control(adb, "text", "放大")
        wait_for(lambda: visible("缩放画面，当前 125%"), "zoom in")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible("单页") and not visible("适宽"), "dismiss zoom only")
        tap_control(adb, "text", "缩放画面，当前 125%")
        tap_control(adb, "text", "适宽")
        tap_control(adb, "text", "第001话")
        wait_for(lambda: visible("全部章节"), "directory over strip")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        time.sleep(.7)
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible("单页") and not visible("全部章节"), "close only the directory")
        assert position(0) == (0, 2000, 1)
        assert position(1)[2] == 0
        for _ in range(6):
            before = position(0)
            adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
            wait_for(lambda: position(1)[2] or position(0) != before, "volume scroll")
            if position(1)[2]:
                break
        second, anchor, _ = position(1)
        assert anchor is not None and position(2)[2] == 0
        tap_control(adb, "text", "单页")
        wait_for(lambda: position(1)[:2] == (second, None), "paged position")
        wait_for(lambda: visible("连读"), "paged controls")
        tap_control(adb, "text", "连读")
        wait_for(lambda: position(1)[:2] == (second, anchor), "restore image position on mode switch")
        tap_control(adb, "text", "单页")
        wait_for(lambda: position(1)[:2] == (second, None), "back to single page")
        tap_control(adb, "text", "切到下一话")
        wait_for(lambda: position(2)[2] > 0, "direct jump to third issue")
        tap_control(adb, "text", "切到上一话")
        wait_for(lambda: visible("第002话") and visible("连读"), "return to second PDF")
        assert position(1)[:2] == (second, None)
        print("PASS Android same-page restoration and adjacent PDF buttons", flush=True)
        width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])
        point = [str(width//2), str(height//2)]

        before_focus = position(1)
        focus_back(adb, point, "连读")
        assert position(1) == before_focus
        before = position(1)
        adb("shell", "input", "tap", *point)
        adb("shell", "input", "tap", *point)
        wait_for(lambda: visible("关闭大图"), "single PDF double tap")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        time.sleep(.4)
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible("连读") and not visible("关闭大图"), "dismiss single page zoom")
        assert position(1) == before
        print("PASS Android PDF inspection, volume key guard, Back and unchanged progress", flush=True)
        key = "KEYCODE_VOLUME_UP" if second else "KEYCODE_VOLUME_DOWN"
        adb("shell", "input", "keyevent", key)
        wait_for(lambda: position(1)[:2] == (1-second, None), "paged volume turn")
        tap_control(adb, "text", "连读")
        wait_for(lambda: position(1)[1] == 0, "return to strip")
        before_focus = position(1)
        focus_back(adb, point, "单页")
        assert position(1) == before_focus
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible("选话，共 3 话") and visible("继续阅读"), "return to comic home")
        print("PASS signed APK zoom, directory, reverse order, nested Back, volume scroll and page turn")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True, help="Disposable Android emulator serial")
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as directory:
        exercise(Path(directory).resolve(), parser.parse_args())
