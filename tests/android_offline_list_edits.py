"""Organize a mixed list or its source groups offline on Android and reconcile on reconnect."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from group_reading import prepare
from android_edit_reading_list import stable_buttons, drag_first_to_third
from offline_list_edits import endpoint, example
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE


def exercise(root, args):
    adb = install_emulator_apk(args)
    tap = stable_buttons(adb)

    def shows(text):
        return any(text in node.get("text", "") for node in controls(adb))

    def point(label):
        def locate():
            return next((n.get("bounds") for n in controls(adb)
                         if (n.get("text") or n.get("content-desc") or "").startswith(label)
                         and n.get("bounds") != "[0,0][0,0]" and n.get("enabled") == "true"), None)

        x, y, right, bottom = map(int, re.findall(r"\d+", wait_for(locate, label)))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    login = dict(name="sample", password=secrets.token_hex(12))
    prepare(root)
    with windows_host(root, args.host, setup=True) as (guest, code):
        client, files, recent = example(guest, code, login)
        if args.groups:
            initial = {g["name"]: g["id"] for g in client.call(ROUTE)["groups"]}
        client.call(endpoint, "POST", dict(owner=recent["owner"], revision=recent["revision"],
                                           change=dict(op="forget")))
        port = urlsplit(guest.base).port
        origin = "http://10.0.2.2:" + str(port)
        enter_room(adb, origin)
        sign_in(adb, login)
        tap("我的")
        tap("我的文件")
        for name in ["虚拟文件夹", "周末", "下载本组", "开始下载"]:
            point(name)
        wait_for(lambda: shows("分组下载完成"), "download finished", 55)
        wait_for(lambda: shows("本机可读 3 本"), "three books plus one outside the list")
    enter_room(adb, origin, offline=True)
    if args.manage or args.groups:
        def enter_name(name):
            def locate():
                return next((n.get("bounds") for n in controls(adb)
                             if n.get("class") == "android.widget.EditText"
                             and n.get("bounds") != "[0,0][0,0]"), None)

            x, y, right, bottom = map(int, re.findall(r"\d+", wait_for(locate, "list name")))
            adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))
            adb("shell", "input", "keycombination", "113", "29")
            adb("shell", "input", "text", name)
            if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
                adb("shell", "input", "keyevent", "KEYCODE_BACK")

        if args.groups:
            tap("整理分组")
            tap("管理分组")
            wait_for(lambda: shows("标签 · 小品"), "selected tag")
            enter_name("River")
            tap("保存名称")
            wait_for(lambda: shows("已改名为「River」"), "renamed tag")
            tap("整理分组")
            tap("管理分组")
            tap("移除分组")
            tap("确认移除")
            wait_for(lambda: shows("已在本机移除"), "tag removed")
            enter_room(adb, origin, offline=True)
            tap("整理分组")
            tap("撤销移除")
            wait_for(lambda: shows("已撤销移除"), "undo after restart")
            tap("整理分组")
            point("虚拟文件夹")  # aria-pressed exposes a ToggleButton in WebView
            tap("管理分组")

            def selected_folder():
                return next((node.get("text").split(" · ")[1] for node in controls(adb)
                             if node.get("text", "").startswith("虚拟文件夹 · ")), None)

            removed = wait_for(selected_folder, "selected folder")
            assert removed in ("随身读", "周末")
            tap("移除分组")
            tap("确认移除")
            wait_for(lambda: shows("已在本机移除"), "folder removed")
            enter_room(adb, origin, offline=True)
            wait_for(lambda: shows("2 项分组设置待同步"), "durable rename and removal")
            with windows_host(root, args.host, port=port) as (guest, _):
                client.base = guest.base
                point("同步")
                expected = dict(initial)
                expected["River"] = expected.pop("小品")
                del expected[removed]

                def synced():
                    return {g["name"]: g["id"] for g in client.call(ROUTE)["groups"]} == expected

                wait_for(synced, "same tag, one removed folder", 45)
                wait_for(lambda: shows("已与服务器同步") and shows("本机可读 3 本"), "downloads intact", 45)
            print("PASS Android offline rename, removal, cold undo, remove folder and verify after restart")
            return

        tap("管理")
        tap("移除清单")
        point("确认移除")
        wait_for(lambda: shows("撤销移除"), "pending removal")
        enter_room(adb, origin, offline=True)
        tap("撤销移除")
        wait_for(lambda: shows("本机可读 3 本"), "restored after restart")
        tap("新建清单")
        enter_name("Trip")
        point("小记3")
        point("小记1")
        point("创建清单")
        wait_for(lambda: shows("第 1 / 2 项 · 小记3"), "local create")
        tap("管理")
        enter_name("Travel")
        tap("保存名称")
        # Android exposes the select's accessible label, not its selected
        # text. Verify the actual value in the editor and again on the server.
        wait_for(lambda: shows("已在本机改名"), "rename saved")
        tap("管理")
        wait_for(lambda: shows("当前清单 · Travel"), "renamed")
        tap("取消")
        enter_room(adb, origin, offline=True)
        wait_for(lambda: shows("第 1 / 2 项 · 小记3"), "preserved new list")
        with windows_host(root, args.host, port=port) as (guest, _):
            client.base = guest.base
            point("同步")

            def published():
                rows = client.call(endpoint+"/lists?copies=true")["lists"]
                return rows if len(rows) == 2 else None

            created, original = wait_for(published, "published", 45)
            assert created["name"] == "Travel" and original["name"] == "行囊"
            assert [a[0] for a in created["list"]["items"]] == [files[i]["id"] for i in (2, 0)]
            wait_for(lambda: not shows("等待同步") and shows("本机可读 2 本"), "synced")
        print("PASS Android create, rename, remove, undo after restart, reconnect and exact order")
        return
    tap("整理清单")
    drag_first_to_third(adb)
    wait_for(lambda: shows("第 3 / 3 项"), "third readable position")
    tap("保存到本机")
    wait_for(lambda: shows("第 4 / 4 项"), "preserved missing book")
    tap("加书")
    point("小记3")
    tap("加入 1 本")
    wait_for(lambda: shows("第 4 / 5 项"), "appended offline")
    enter_room(adb, origin, offline=True)
    wait_for(lambda: shows("第 4 / 5 项"), "draft retained after restart")
    wait_for(lambda: shows("等待同步"), "pending sync")
    with windows_host(root, args.host, port=port) as (guest, _):
        client.base = guest.base
        point("同步")

        def committed():
            row = client.call(endpoint+"/lists?copies=true")["lists"][0]
            return row if row["start"] == 3 and row["total"] == 5 else None

        row = wait_for(committed, "reconnect and persist", 45)
        assert [entry[0] for entry in row["list"]["items"]] == [files[i]["id"] for i in (3, 1, 4, 0, 2)]
        wait_for(lambda: not shows("等待同步") and shows("本机可读 4 本"), "clean state")
        print("PASS Android stopped server, touch reorder, missing slot, append, restart and reconnect")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--manage", action="store_true")
    mode.add_argument("--groups", action="store_true")
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
