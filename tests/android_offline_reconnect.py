"""Use a signed APK and stop only the test server, keeping the emulator connected."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(text):
        tap_control(adb, "text", text)

    def visible(text):
        return any(node.get("text") == text for node in controls(adb))

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, account)
        port = urlsplit(guest.base).port
        origin = "http://10.0.2.2:" + str(port)
        enter_room(adb, origin)
        sign_in(adb, account)
        tap("打开《山海夜航》")
        wait_for(lambda: visible("排版"), "opened novel")
        tap("工具")
        tap("下载到本机")
        tap("开始下载")
        wait_for(lambda: visible("打开《山海夜航》"), "offline copy")
        print("PASS downloaded signed APK fixture", flush=True)
        initial = client.call(path)
        assert initial["page"] == 0 and initial["offset"] == 0

    enter_room(adb, origin, offline=True)
    tap("打开《山海夜航》")
    wait_for(lambda: visible("目录"), "local compact toolbar")
    width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])
    def shortcuts():
        return any("收起快捷栏" in (n.get("text") or n.get("content-desc") or "") for n in controls(adb))

    assert not shortcuts()
    adb("shell", "input", "tap", str(width // 2), str(height // 2))
    wait_for(shortcuts, "offline shortcuts")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: not shortcuts() and visible("目录"), "back to compact offline reader")
    tap("工具")
    wait_for(lambda: visible("阅读工具"), "local reading tools")
    tap("离线朗读")
    wait_for(lambda: visible("后台朗读"), "local speech controls")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: not visible("阅读工具") and visible("排版"), "return to page")
    tap("排版")
    tap("翻页")
    tap("滚动连读")
    tap("左手")
    tap("专注阅读")
    adb("shell", "input", "tap", str(width // 7), str(height // 2))
    time.sleep(.8)
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("排版"), "local page")
    print("PASS offline after process restart while server stopped", flush=True)

    # Only the active article exposes its text to accessibility services.
    # Page 2 of the generated fixture starts at line 29.
    def current_page():
        nodes = controls(adb)
        lines = [int(n) for node in nodes for n in re.findall(r"第(\d+)行", node.get("text", ""))]
        label = next((n.get("text") for n in nodes if n.get("text", "").startswith("全书进度 ")), "")
        if lines and label:
            print("offline", min(lines), label, flush=True)
            return int(min(lines) >= 29), label
        return None, ""

    def scroll_to(expected):
        start, end = (75, 22) if expected else (24, 75)
        for _ in range(12):
            adb("shell", "input", "swipe", str(width // 2), str(height * start // 100),
                str(width // 2), str(height * end // 100), "460")
            time.sleep(.55)
            page, label = current_page()
            if page == expected:
                return label
        raise AssertionError("No offline scroll transition to page " + str(expected))

    assert current_page()[0] == 0
    forward = scroll_to(1)
    tap("工具")
    tap("本书书签")
    tap("在此处添加书签")
    wait_for(lambda: any("待同步" in node.get("text", "") for node in controls(adb)), "pending bookmark")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("排版"), "back from bookmark list")
    enter_room(adb, origin, offline=True)

    def tap_visible(label):
        def find():
            return next((n.get("bounds") for n in controls(adb)
                         if label in (n.get("text") or n.get("content-desc") or "")), None)

        x, y, right, bottom = map(int, re.findall(r"\d+", wait_for(find, label)))
        adb("shell", "input", "tap", str((x + right) // 2), str((y + bottom) // 2))

    tap_visible("离线笔记")
    tap("书签")
    wait_for(lambda: visible("待同步"), "unsynced bookmark in local notebook")
    tap_visible("第 2 页")
    wait_for(lambda: current_page() == (1, forward), "bookmark location after restart")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("待同步"), "back to notebook")
    tap_visible("筛选书籍和标签")
    wait_for(lambda: visible("应用筛选"), "notebook options")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: not visible("应用筛选") and visible("待同步"), "back dismisses filters")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    tap("打开《山海夜航》")
    wait_for(lambda: current_page() == (1, forward), "offline forward progress after restart")
    print("PASS cold local notebook, opening unsynced bookmark and system Back", flush=True)
    tap("工具")
    tap("本书书签")
    wait_for(lambda: any("待同步" in node.get("text", "") for node in controls(adb)), "recovered bookmark")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("排版"), "return after restart")
    back = scroll_to(0)
    assert back != "全书进度 0%", "reverse lost the last lines of page one"
    enter_room(adb, origin, offline=True)
    tap("打开《山海夜航》")
    wait_for(lambda: current_page() == (0, back), "offline reverse progress after restart")
    print("PASS Android forward, cold restart and reverse scroll while offline", flush=True)

    with windows_host(root, args.host, port=port) as (guest, _):
        assert guest.base == client.base
        wait_for(lambda: client.call(path)["offset"] > 0, "reconnect without network change", seconds=78)
        saved = client.call(path)
        assert saved["page"] == 0 and saved["revision"] > initial["revision"]
        print("PASS automatic recovery to text offset", saved["offset"], flush=True)
        marks = wait_for(lambda: client.call("/me/bookmarks")["items"], "offline bookmark sync")
        mark, = marks
        assert mark["book"] == path.split("/")[-1] and mark["page"] == 1
        body = client.call(path + "/pages/1")["text"]
        assert mark["quote"] == body[mark["offset"]:mark["offset"] + 40]
        print("PASS offline bookmark on page two survived process restart and reconnect", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True, help="Disposable Android emulator")
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
