"""Use only an explicitly selected disposable emulator and synthetic books."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)

    def visible(label):
        return any(n.get("text") == label for n in controls(adb))

    def tap(label):
        tap_control(adb, "text", label)

    prepare(root, 3, with_directory=True)
    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert not admin.call("/books/scan", "POST")["failed"]
        group, = admin.call("/comic-series?gallery=1")
        admin.call("/me/comic-jacket", "PUT", dict(group["jacket"], folder=group["folder"],
                                                    book=group["chapters"][2]["book"]))
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("选话，共 3 话"), "online single-series home")
        tap("选话，共 3 话")
        wait_for(lambda: visible("全部章节"), "online comic details")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: not visible("全部章节"), "return to online home")
        tap_control(adb, "content-desc", "下载漫画")
        wait_for(lambda: visible("选第 1–3 话"), "download current block")
        tap("选第 1–3 话")
        wait_for(lambda: any(n.get("text", "").startswith("已选 3 项") for n in controls(adb)), "three episodes without cover")
        tap("整套全选")
        tap("下载所选")
        wait_for(lambda: visible("漫画已下载 4 项。"), "downloaded series", 55)
        print("PASS signed APK stored three issues plus the cover", flush=True)

    # enter_room force-stops the application. The server is no longer running.
    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible("离线选话"), "cold offline shelf")
    tap("空间管理")
    wait_for(lambda: visible("全选本组"), "device storage")
    tap("全选本组")
    wait_for(lambda: any(n.get("text", "").startswith("已选 4 项") for n in controls(adb)), "selected copies")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("离线选话"), "closed storage with no changes")
    print("PASS offline storage selection and Back without removal", flush=True)
    tap("离线选话")
    wait_for(lambda: visible("未读 3 话"), "offline directory with no recorded progress")
    wait_for(lambda: any("我的封面" in n.get("text", "") for n in controls(adb)), "offline personal jacket")
    print("PASS personal PDF jacket after stopping server and restarting APK", flush=True)
    tap("分话预览")
    wait_for(lambda: visible("第001话"), "number-only directory")
    tap("分话预览")
    wait_for(lambda: visible("第003话"), "restored gallery")
    tap("未读 3 话")
    tap_control(adb, "text", "第001话", button=True)
    wait_for(lambda: visible("1 / 3 页"), "CBZ first page")
    tap("1 / 3 页")
    wait_for(lambda: visible("跳到指定页"), "offline page chooser")
    tap_control(adb, "text", "第 2 页", button=True)
    wait_for(lambda: visible("2 / 3 页"), "offline grid jump")
    tap("上一页")
    wait_for(lambda: visible("1 / 3 页"), "return to first page")
    tap("工具")
    wait_for(lambda: visible("放大图页"), "expanded tools")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("1 / 3 页") and not visible("放大图页"), "Back closes only the tools")
    for i in (2, 3):
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: visible(f"{i} / 3 页"), "offline page turn")
    tap("下一话")
    wait_for(lambda: visible("1 / 2 页"), "PDF issue")
    tap("下一页")
    wait_for(lambda: visible("2 / 2 页"), "second PDF page")
    enter_room(adb, origin, offline=True)
    tap("阅读 · 第002话")
    wait_for(lambda: visible("2 / 2 页"), "saved page after process restart")
    print("PASS stopped host, Android cold launch, volume keys, cross-format navigation and restored page")
    tap("连读")
    # The thumb row exposes the jump action and page together to TalkBack.
    # Match both in one hierarchy so a stale page from the old issue cannot pass.
    def strip_page(issue, pages):
        labels = {n.get("text") for n in controls(adb)}
        if f"第{issue:03}话 ▾" not in labels:
            return None
        return next((i for i in range(1, pages+1) if f"跳到指定页，当前第 {i} 页" in labels), None)

    wait_for(lambda: strip_page(2, 2) == 2, "continuous PDF")
    for _ in range(2):
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        if strip_page(3, 3):
            break
    page = wait_for(lambda: strip_page(3, 3), "volume key crossed from PDF to image directory")
    enter_room(adb, origin, offline=True)
    tap("阅读 · 第003话")
    wait_for(lambda: strip_page(3, 3) == page, "cold offline strip position")
    tap("第003话 ▾")
    wait_for(lambda: visible("在读 3 话"), "three visited issues in offline directory")
    tap("在读 3 话")
    tap_control(adb, "text", "第002话 第 2 页", button=True)
    wait_for(lambda: strip_page(2, 2) == 2, "back to previous PDF inside strip")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("离线选话"), "back to offline library")
    print("PASS offline continuous reading, volume across issues, cold resume, issue picker and Back")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
