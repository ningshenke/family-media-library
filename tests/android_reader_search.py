"""Open search results, step through the text and return on a disposable Android WebView."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_novel_navigation import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap_matching(match, label):
        def find():
            return next((n.get("bounds") for n in controls(adb) if match(n)), None)

        left, top, right, bottom = map(int, re.findall(r"\d+", wait_for(find, label)))
        adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap_control(adb, "text", "继续阅读")
        def shortcut(title):
            tap_matching(lambda n: title in (n.get("text") or n.get("content-desc") or ""), title)

        def has(label):
            return any(label in (n.get("text") or n.get("content-desc") or "") for n in controls(adb))

        wait_for(lambda: has("更多阅读操作"), "one row by default")
        assert not has("朗读设置")
        width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])
        adb("shell", "input", "tap", str(width // 2), str(height // 2))
        wait_for(lambda: has("收起快捷栏"), "centre tap shows shortcuts")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: has("更多阅读操作"), "system back folds shortcuts without leaving the book")
        shortcut("更多阅读操作")
        shortcut("朗读设置")
        wait_for(lambda: any("语速" in n.get("text", "") for n in controls(adb)), "voice settings")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any(n.get("text") == "目录" for n in controls(adb)), "return from settings")
        shortcut("搜索正文")
        wait_for(lambda: any(n.get("class") == "android.widget.EditText" and n.get("focused") == "true"
                             for n in controls(adb)), "focused search field")
        adb("shell", "input", "text", "81")
        adb("shell", "input", "keyevent", "KEYCODE_ENTER")
        tap_matching(lambda n: "第81章" in n.get("text", ""), "chapter 81 result")
        wait_for(lambda: client.call(path)["page"] == 80, "first search hit")
        tap_control(adb, "text", "下一处")
        wait_for(lambda: client.call(path)["page"] == 180, "next hit")
        print("PASS search via Android keyboard and step to the next hit", flush=True)
        tap_matching(lambda n: "查看搜索结果" in n.get("text", ""), "results")
        nodes = controls(adb)
        assert any("第181章" in n.get("text", "") for n in nodes)
        assert any(n.get("class") == "android.widget.EditText" and n.get("text") == "81"
                   and n.get("focused") == "false" for n in nodes)
        tap_control(adb, "text", "回到原处")
        wait_for(lambda: client.call(path)["page"] == 162, "return position")
        wait_for(lambda: any("第163章" in n.get("text", "") for n in controls(adb)), "restored chapter")
        saved = client.call(path)
        assert saved["offset"] == 0 and saved["revision"] == 4
        print("PASS reopen results without focus, return to chapter 163 on screen and server", flush=True)

        client.call(path + "/bookmarks", "POST", dict(page=80, offset=0))
        back = lambda: adb("shell", "input", "keyevent", "KEYCODE_BACK")
        back()
        shortcut("我的笔记")
        tap_control(adb, "text", "书签")
        wait_for(lambda: has("第81章"), "bookmark excerpt")
        assert client.call(path)["page"] == 162
        shortcut("第81章")
        wait_for(lambda: client.call(path)["page"] == 80, "open bookmarked chapter")
        back()
        wait_for(lambda: has("我的笔记") and has("第81章"), "return to bookmarked text in list")
        shortcut("筛选书籍和标签")
        wait_for(lambda: has("应用筛选"), "search options")
        back()
        wait_for(lambda: has("第81章") and not has("应用筛选"), "system Back dismisses filter first")
        back()
        wait_for(lambda: has("继续阅读"), "back to shelf")
        print("PASS notebook, bookmark navigation, filter dismissal and return to shelf")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
