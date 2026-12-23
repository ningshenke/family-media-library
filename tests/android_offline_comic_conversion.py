"""Convert a virtual folder to a comic collection offline and recover it after restarting or changing address."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from address_recovery import launcher, screen
from android_comic_release import sign_in, wait_for
from android_group_downloads import bounds
from android_session import enter_room, install_emulator_apk, tap_control
from offline_issue_moves import PATH, prepare, seed
from windows_organizer_all import change, route
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 35)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def visible(label):
        return bool(bounds(adb, label))

    def open_roster():
        tap("整理分组")
        tap("漫画合集")

    def edit():
        tap("整理分组")
        tap("虚拟文件夹")
        tap("设为合集")
        wait_for(lambda: visible("整个文件夹共 5 项"), "preview full count")
        tap("确认转换")
        wait_for(lambda: visible(pending), "local collection")

    pending = "合集转换待同步 · 可在整理分组撤销"
    prepare(root)
    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, files, state = seed(account, guest, code)
        port = urlsplit(guest.base).port
        origin = "http://10.0.2.2:" + str(port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("选话，共 4 话"), "personal series")
        tap_control(adb, "content-desc", "下载漫画")
        tap_control(adb, "text", "整套全选")
        tap("下载所选")
        wait_for(lambda: visible("漫画已下载 4 项。"), "four issues on device", 55)
        wait_for(lambda: visible("调整话序"), "manual order")
        change(client, route(), client.call(route()), op="comicFolder", group=state["groups"][0]["id"], enabled=False)
        tap("同步进度与笔记")
        wait_for(lambda: visible("散篇5") and not visible("调整话序"), "standalone chapter")
        print("PASS four downloads ready without a manual collection", flush=True)
    enter_room(adb, origin, offline=True)
    edit()
    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible(pending), "survived process restart")
    if not args.change_address:
        open_roster()
        tap("撤销转换")
        tap("确认撤销")
        wait_for(lambda: visible("已撤销合集转换。"), "undo")
        assert not visible(pending)
        edit()
        print("PASS service stopped, conversion, app restart and undo", flush=True)
    with windows_host(root, args.host, port=0 if args.change_address else port) as (guest, _):
        client.base = guest.base

        def matched():
            request = dict(owner=state["owner"], items=files)
            rows = client.call(PATH+"?sequence=1", "POST", request)["items"]
            numbers = [r.get("sequence", {}).get("number") for r in rows]
            return (rows[2]["hidden"] and numbers == [1, 2, 3, 4, 5]
                    and all(r["sequence"]["group"] == state["groups"][0]["id"] for r in rows))

        if args.change_address:
            address = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
            assert address != origin
            enter_room(adb, address)
            sign_in(adb, account)
            wait_for(lambda: visible("我的书架"), "new address login")

            def review_old():
                launcher(adb)
                for label in ("换址后找回旧下载", "选择旧地址", origin, "核对分组与隐藏"):
                    tap_control(adb, "text", label)

            review_old()
            screen(adb, "待核对 1 项")
            screen(adb, "设为漫画合集 · 5 项")
            tap_control(adb, "text", "保留手机")
            tap_control(adb, "text", "确认")
            screen(adb, "已同步 1 项整理设置")
            assert matched()
            review_old()
            screen(adb, "旧地址没有待同步的整理设置")
            print("PASS changed server address, folder conversion verified, no pending replay", flush=True)
            return
        tap_control(adb, "text", "同步进度与笔记")
        wait_for(matched, "server issue positions", 45)
        wait_for(lambda: visible("调整话序") and not visible(pending), "confirmed order")
        print("PASS membership, numbering and hidden flag confirmed after reconnection", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--apk", type=Path, required=True)
    p.add_argument("--change-address", action="store_true")
    p.add_argument("--serial", required=True)
    p.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
