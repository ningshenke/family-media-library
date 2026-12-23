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
        last = "/books/" + group["chapters"][3]["book"]
        admin.call(last+"/progress", "PUT", dict(page=0, revision=0))
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        tap_control(adb, "content-desc", "下载漫画")
        wait_for(lambda: visible("下载所选"), "download options")
        tap("第001话")
        tap("第003话")
        tap("下载所选")
        wait_for(lambda: visible("漫画已下载 2 项。"), "downloaded issues", 55)
        assert admin.call(last)["revision"] == 1
        print("PASS downloaded only the first and third issues", flush=True)

    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible("漏读 2 话"), "offline shelf")
    tap("漏读 2 话")
    wait_for(lambda: visible("第 2 话 · 未读 · 未下载 · 联网补下载"), "remote skipped issue")
    tap("第001话 已下载")
    wait_for(lambda: visible("1 / 3 页"), "local skipped issue")
    adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
    wait_for(lambda: visible("2 / 3 页"), "volume key")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("漏读 1 话"), "local progress changed the count")
    enter_room(adb, origin, offline=True)
    tap("漏读 1 话")
    wait_for(lambda: visible("未下载 1 话"), "offline remote count after restart")
    assert not visible("第001话 已下载")
    tap("第 2 话 · 未读 · 未下载 · 联网补下载")
    wait_for(lambda: visible("联网后再补下载"), "offline download explanation")
    print("PASS service stopped, cold starts, actual missed issue and retained unsynced page")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
