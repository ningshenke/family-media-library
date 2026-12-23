"""Recover private organization after a phone changes server addresses on a disposable emulator."""
import argparse
from copy import copy
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from address_recovery import launcher, origin, screen
from android_session import enter_room, install_emulator_apk, run_webview, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    adb = install_emulator_apk(args)
    login = dict(name="成员", password=secrets.token_hex(14))
    manager = dict(name="馆员", password=secrets.token_hex(14))

    def view(base, account, action, enter=True):
        run_webview(args, adb, base, account, "android_address_recovery.cjs", enter, (action,))

    def tap(text):
        tap_control(adb, "text", text)

    def select():
        launcher(adb)
        for label in ("换址后找回旧下载", "选择旧地址", origin(old), "核对分组与隐藏"):
            tap(label)

    with windows_host(root, args.host, setup=True) as (guest, code):
        old = guest.base
        admin = Client(old, guest.call("/auth/setup", "POST", dict(manager, code=code))["token"])
        admin.call("/users", "POST", login)
        user = Client(old, guest.call("/auth/login", "POST", login)["token"])
        ids = {}
        for title in ["过桥", "归帆"]:
            body = (title+"春水初生，行人过桥。\n") * 2900
            ids[title] = admin.call("/books?"+urlencode(dict(name=title+".txt")), "POST", body.encode())["id"]
        state = change(user, ROUTE, user.call(ROUTE), op="create", name="暂存", category="tag",
                       files=[dict(kind="books", id=ids["过桥"])])
        state = change(user, ROUTE, state, op="create", name="出发", category="folder")
        folder = next(g["id"] for g in state["groups"] if g["name"] == "出发")
        view(old, login, "download")
    enter_room(adb, origin(old), offline=True)
    view(old, login, "advance", False)
    run_webview(args, adb, old, {}, "android_moved_groups.cjs", False)
    print("PASS old address stopped with two downloads and five unsent edits", flush=True)
    with windows_host(root, args.host) as (guest, _):
        new = guest.base
        assert new != old
        admin.base = user.base = new
        view(new, manager, "login")
        select()
        screen(adb, "书房或账号与旧下载不一致")
        assert not admin.call(ROUTE)["groups"]
        view(new, manager, "logout")
        view(new, login, "login", False)
        if args.release:
            installed = copy(args)
            installed.apk = args.release
            adb = install_emulator_apk(installed)
        print("PASS unrelated login refused", flush=True)
        state = change(user, ROUTE, state, op="rename", group=folder, name="返程")
        select()
        screen(adb, "待核对 5 项")
        screen(adb, "返程")
        state = change(user, ROUTE, state, op="create", name="海上", category="folder")
        tap("保留手机")
        tap("确认")
        screen(adb, "记录已变化")
        assert user.call(ROUTE)["revision"] == state["revision"]
        print("PASS stale choice rejected without consuming the phone batch", flush=True)
        tap("核对分组与隐藏")
        screen(adb, "待核对 5 项")
        tap("保留手机")
        tap("确认")
        screen(adb, "已同步 5 项整理设置")
        saved = user.call(ROUTE)
        mapping = {g["id"]: g["name"] for g in saved["groups"]}
        assert next(g for g in saved["groups"] if g["name"] == "暂存")["hidden"]
        assert len([name for name in mapping.values() if name == "海边"]) == 1
        assert {mapping[g] for g in next(f for f in saved["files"] if f["id"] == ids["归帆"])["groups"]} == {"返程", "海边"}
        assert {book["id"] for book in user.call("/books")} == {ids["归帆"]}
        assert {book["id"] for book in admin.call("/books")} == set(ids.values())
        select()
        screen(adb, "旧地址没有待同步的整理设置")
        tap("确认刷新")
        screen(adb, "旧下载已采用新书房的整理设置")
        tap("核对待同步的阅读位置")
        screen(adb, "2 本书的位置待同步")
        tap("归帆")
        tap("采用手机位置")
        screen(adb, "1 本书的位置待同步")
        assert user.call("/books/"+ids["归帆"])["page"] == 1
        tap("返回换址选项")
        tap("打开旧地址的离线书房")
        screen(adb, "归帆")
        print("PASS recovery after process restart, refreshed old shelf and private memberships", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--release", type=Path)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
