"""Inspect chapter states and ranges on a disposable Android emulator."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_issue_overview import prepare, seed


def exercise(root, args):
    adb = install_emulator_apk(args)
    prepare(root)

    def shown(label):
        return any(n.get("text") == label for n in controls(adb))

    def tap(label):
        tap_control(adb, "text", label)

    def back():
        adb("shell", "input", "keyevent", "KEYCODE_BACK")

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, books = seed(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        wait_for(lambda: shown("阅读总览"), "home overview")
        tap("阅读总览")
        wait_for(lambda: shown("查看未读 151 话"), "unread shortcut")
        wait_for(lambda: shown("25–48 话"), "range containing current issue")
        tap("阅读总览")
        wait_for(lambda: not shown("25–48 话"), "closed overview")
        tap("阅读总览")
        wait_for(lambda: shown("查看未读 151 话"), "reopened overview")
        tap("查看未读 151 话")
        wait_for(lambda: shown("未读 151"), "filtered issue list")
        tap("第 72 话之前未读的 66 话")
        wait_for(lambda: shown("漏读 66"), "only earlier unread issues")
        tap("返回全部")
        wait_for(lambda: shown("全部章节"), "return from missed issues")
        tap("定位上次")
        wait_for(lambda: shown("全部章节") and any("第038话" in n.get("text", "") and
                 "上次" in n.get("text", "") for n in controls(adb)), "saved issue retained")
        back()
        wait_for(lambda: shown("查看在读 2 话"), "return to overview")
        tap("查看在读 2 话")
        wait_for(lambda: shown("在读 2"), "reading filter")
        tap("分话进度总览")
        wait_for(lambda: shown("25–48 话") and shown("返回分话目录"), "directory map")
        back()
        wait_for(lambda: shown("在读 2") and shown("分话进度总览"), "back to previous filter")
        tap("分话进度总览")
        tap("查看未读 151 话")
        wait_for(lambda: shown("未读 151"), "map status filter")
        tap("分话进度总览")
        tap("25–48 话")
        wait_for(lambda: any("第038话" in n.get("text", "") and
                 "上次" in n.get("text", "") for n in controls(adb)), "current range")
        def shelf():
            return {b["id"] for b in client.call("/books") if b["onShelf"]}

        before = shelf()
        tap("加入我的书架")
        wait_for(lambda: shown("挑选分话"), "shelf choices")
        back()
        wait_for(lambda: shown("分话进度总览"), "cancel shelf")
        assert shelf() == before
        back()
        wait_for(lambda: shown("查看已读 3 话"), "finished shortcut")
        tap("查看已读 3 话")
        wait_for(lambda: shown("已读 3"), "finished filter")
        back()
        wait_for(lambda: shown("查看未读 151 话"), "overview after closing")
        tap("继续阅读")
        wait_for(lambda: shown("跳到指定页，当前第 2 页"), "resumed original page")
        assert client.call(books[38])["imageY"] == 3250
        assert all(client.call(books[i])["revision"] == 0 for i in (3, 37, 72, 145))
        print("PASS Android issue counts, directory filters, Back and correct comic resume")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
