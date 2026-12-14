"""Check the signed WebView client on a disposable Android emulator."""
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
from windows_shelf_selection import prepare, shelved


def exercise(directory, args):
    adb = install_emulator_apk(args)
    prepare(directory, count=8)

    def tap(text):
        tap_control(adb, "text", text)

    # On a short phone the issue grid can put the shelf toolbar below the fold.
    width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])

    def scroll_shelf(down):
        y1, y2 = height * 7 // 10, height * 3 // 10
        if not down:
            y1, y2 = y2, y1
        adb("shell", "input", "swipe", str(width//2), str(y1), str(width//2), str(y2), "450")

    with windows_host(directory, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert not client.call("/books/scan", "POST")["failed"]
        group, = client.call("/comic-series")
        issue = {c["number"]: c["book"] for c in group["chapters"]}
        client.call("/books/"+issue[4]+"/progress", "PUT", dict(page=1, revision=0))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        tap("第002话")
        wait_for(lambda: client.call("/books/"+issue[2])["revision"] > 0, "open second issue from home grid")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("选话，共 8 话")
        wait_for(lambda: any(n.get("text") == "全部章节" for n in controls(adb)), "combined directory")
        tap("单页")
        wait_for(lambda: any(n.get("text") == "单页打开" for n in controls(adb)), "explicit page mode")
        tap_control(adb, "class", "android.widget.EditText")
        adb("shell", "input", "text", "7")
        adb("shell", "input", "keyevent", "KEYCODE_ENTER")
        wait_for(lambda: client.call("/books/"+issue[7])["revision"] > 0, "selected seventh issue")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("选话，共 8 话")
        for _ in range(2):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            if not any(n.get("text") == "全部章节" for n in controls(adb)):
                break
        assert not shelved(client) and client.call("/books/"+issue[4])["page"] == 1
        print("PASS single-page choice, direct jump, Back, cancel and retained fourth issue", flush=True)
        tap("加入书架")
        tap("挑选分话")
        tap("第003话")
        tap("第006话")
        tap("加入书架")
        wait_for(lambda: shelved(client) == {issue[3],issue[6]}, "selected issues")
        wait_for(lambda: any(n.get("text") == "我的书架" for n in controls(adb)), "shelf summary")
        scroll_shelf(True)
        tap("切换到列表")
        tap("切换到封面")
        wait_for(lambda: any(n.get("text") == "切换到列表" for n in controls(adb)), "restored covers")
        assert shelved(client) == {issue[3],issue[6]}
        print("PASS Android shelf display switch retained selected books", flush=True)
        scroll_shelf(False)
        tap("书架")
        wait_for(lambda: any(n.get("text") == "取消书架搜索" for n in controls(adb)), "shelf search")
        adb("shell", "input", "text", "006")
        wait_for(lambda: any("匹配 1 / 8 话" in n.get("text", "") for n in controls(adb)), "single matching issue")
        tap("全库")
        wait_for(lambda: any(n.get("text") == "云海行舟 · 第006话" for n in controls(adb)), "family issue hit")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any("匹配 1 / 8 话" in n.get("text", "") for n in controls(adb)), "Back restores shelf query")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        if any(n.get("text") == "取消书架搜索" for n in controls(adb)):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any(n.get("text") == "继续阅读" for n in controls(adb)), "restored home")
        assert shelved(client) == {issue[3], issue[6]}
        print("PASS Android shelf-only search and return without changing membership", flush=True)
        scroll_shelf(True)
        tap("选书入架")
        tap("第005话")
        wait_for(lambda: any(n.get("text") == "核对已选 1 项" for n in controls(adb)), "inline issue selection")
        tap("全选结果")
        tap("核对已选 7 项")
        tap("取消勾选")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("核对已选 7 项")
        tap("取消勾选")
        tap("确定")
        tap("全选结果")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any(n.get("text") == "我的书架" for n in controls(adb)), "return to shelf")
        tap("书库")
        tap("搜全库")
        wait_for(lambda: any(n.get("text") == "返回书库" for n in controls(adb)), "global search")
        # With a soft keyboard the first Back only dismisses the keyboard.
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        if any(n.get("text") == "返回书库" for n in controls(adb)):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any(n.get("text") == "搜全库" for n in controls(adb)), "restore local search")
        assert shelved(client) == {issue[3],issue[6]}
        print("PASS signed client inline issue selection, review, scoped search and Back on Android")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
