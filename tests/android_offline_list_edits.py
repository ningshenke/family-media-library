"""Organize a mixed list offline on Android, restart and reconcile on reconnect."""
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
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
