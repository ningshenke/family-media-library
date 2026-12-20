"""Exercise the chapter shortcut on a disposable Android emulator with a signed APK."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_novel_navigation import prepare
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(text):
        tap_control(adb, "text", text)

    def tap_label_containing(text):
        # The scroll container's accessible text includes every chapter title.
        label = wait_for(lambda: next((n.get("text") for n in controls(adb)
                                       if n.get("class") == "android.widget.Button"
                                       and text in n.get("text", "")), None), text)
        tap_control(adb, "text", label, button=True)

    def visible(text):
        return any(text in node.get("text", "") for node in controls(adb))

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(14))
        client, path = prepare(guest, code, account)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("青山渡"), "signed in")
        enter_room(adb, origin, offline=True)
        tap("下载书籍")
        tap("从上次位置选 10 章")
        wait_for(lambda: visible("163–172"), "chapter preview")
        print("PASS reading position shortcut", flush=True)
        tap("开始下载")
        wait_for(lambda: visible("已下载第 163–172 页"), "saved pages")
        tap("下载后续")
        wait_for(lambda: visible("完整 20 章") and visible("新增 10 页"), "extension preview")
        tap("我的下载")
        wait_for(lambda: visible("已下载第 163–172 页"), "unchanged after cancel")
        tap_label_containing("完整 10 章")
        wait_for(lambda: visible("10 个章节"), "short directory")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("下载后续")
        tap("整本")
        data = client.call(ROUTE)
        book = next(f for f in data["files"] if f["title"] == "青山渡")
        files = [dict(kind="books", id=book["id"])]
        data = change(client, ROUTE, data, op="hide", files=files, hidden=True)
        tap("开始下载")
        wait_for(lambda: visible("本机分组") and not visible("青山渡"), "hidden excerpt and task")
        enter_room(adb, origin, offline=True)
        wait_for(lambda: visible("本机分组") and not visible("青山渡"), "restart while hidden")
        change(client, ROUTE, data, op="hide", files=files, hidden=False)
        enter_room(adb, origin, offline=True)
        wait_for(lambda: visible("已下载第 163–172 页"), "restore previous excerpt")
        tap("继续下载")
        wait_for(lambda: visible("完整 245 章"), "whole directory")
        print("PASS stale selection held, old excerpt preserved, restart and resume", flush=True)
        assert client.call(path)["page"] == 162
    enter_room(adb, origin, offline=True)
    tap("打开《青山渡》")
    wait_for(lambda: visible("暮色沿着石阶"), "downloaded text")
    wait_for(lambda: visible("第163章"), "restored chapter")
    print("PASS cold start with server stopped, page 163 and text", flush=True)
    enter_room(adb, origin, offline=True)
    tap_label_containing("完整 245 章")
    wait_for(lambda: visible("下一组") and visible("第163章"), "downloaded directory at previous chapter")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("离线阅读") and not visible("下一组"), "Back to downloads")
    tap_label_containing("完整 245 章")
    tap_label_containing("第166章")
    wait_for(lambda: visible("第166章") and visible("暮色沿着石阶"), "direct chapter jump")
    print("PASS offline directory, system Back, chapter 166 and text", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True, help="Disposable Android emulator")
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
