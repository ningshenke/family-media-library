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


def exercise(root, args, resume=None):
    adb = install_emulator_apk(args)

    def visible(label):
        return any(n.get("text") == label for n in controls(adb))

    def tap(label):
        tap_control(adb, "text", label)

    prepare(root, 5, with_directory=True)
    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert not admin.call("/books/scan", "POST")["failed"]
        group, = admin.call("/comic-series?gallery=1")
        last = "/books/" + group["chapters"][5]["book"]
        admin.call(last+"/progress", "PUT", dict(page=0, revision=0))
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("第005话"), "comic strip ready")
        tap_control(adb, "content-desc", "下载漫画")
        wait_for(lambda: visible("下载所选"), "download options")
        tap("第001话")
        tap("第005话")
        tap("下载所选")
        wait_for(lambda: visible("漫画已下载 2 项。"), "downloaded issues", 55)
        tap("漏读 4 话")
        tap("批量补下载")
        wait_for(lambda: visible("已选 0 / 3"), "only missing and skipped issues")
        tap("全选")
        wait_for(lambda: visible("已选 3 / 3"), "all missing issues")
        if resume:
            resume(adb, origin, tap, visible)
        tap("核对所选")
        wait_for(lambda: visible("共 3 话"), "review count")
        wait_for(lambda: any("1 话大小未知" in n.get("text", "") for n in controls(adb)), "image folder size")
        tap("调整选择")
        wait_for(lambda: visible("已选 3 / 3"), "adjustment retains choices")
        tap("核对所选")
        tap("确认下载")
        wait_for(lambda: visible("漫画已下载 3 项。"), "bulk recovery", 60)
        assert admin.call(last)["revision"] == 1
        print("PASS signed APK downloaded two, reviewed the missing three and filled the batch", flush=True)

    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible("漏读 4 话"), "offline shelf")
    assert not visible("续选漏读")
    tap("漏读 4 话")
    wait_for(lambda: visible("第003话 已下载"), "directory issue available")
    assert not visible("批量补下载")
    tap("第003话 已下载")
    wait_for(lambda: visible("1 / 3 页"), "open recovered directory pages")
    adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
    wait_for(lambda: visible("2 / 3 页"), "volume key")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("漏读 3 话"), "local position counted")
    enter_room(adb, origin, offline=True)
    tap("阅读 · 第003话")
    wait_for(lambda: visible("2 / 3 页"), "retained position")
    print("PASS stopped host, offline launch, volume key and restored page on a newly downloaded issue")


def main(resume=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args(), resume)


if __name__ == "__main__":
    main()
