"""Verify offline folder moves and undo in a signed APK on a disposable emulator."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import sign_in, wait_for
from android_group_downloads import bounds
from android_session import enter_room, install_emulator_apk, tap_control
from audio_uploads import sample
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    adb = install_emulator_apk(args)
    for n, title in enumerate(["01清风", "02细雨", "03归途"]):
        folder = root / ("music/专辑"+str(n+1))
        folder.mkdir(parents=True)
        (folder / (title+".wav")).write_bytes(sample(71+n))

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 35)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def open_moves():
        tap("整理分组")
        tap("虚拟文件夹")
        tap("移动文件")

    def move():
        open_moves()
        tap("全选结果")
        tap("选择目标 · 3")
        wait_for(lambda: bounds(adb, "从原文件夹移出 3 项，加入目标 2 项"), "overlap preview")
        tap("返回选择")
        tap("选择目标 · 3")
        tap("确认移动 3 项")
        wait_for(lambda: bounds(adb, "已在本机移到「夜航」"), "saved move")

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        client.call("/music/scan", "POST")
        data = client.call(ROUTE)
        files = [dict(id=i["id"], kind="music") for i in data["files"]]
        assert len(files) == 3
        for name, entries in [("出门", files), ("夜航", files[:1])]:
            data = change(client, ROUTE, data, op="create", category="folder", name=name, files=entries)
        dest = next(g["id"] for g in data["groups"] if g["name"] == "夜航")
        port = urlsplit(guest.base).port
        origin = "http://10.0.2.2:" + str(port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds(adb, "我的书架"), "signed in")
        for label in ("我的", "我的文件", "虚拟文件夹", "出门", "下载本组", "开始下载"):
            tap(label)
        wait_for(lambda: bounds(adb, "分组下载完成"), "downloads", 45)
        print("PASS signed APK downloaded three albums", flush=True)
    enter_room(adb, origin, offline=True)
    move()
    enter_room(adb, origin, offline=True)
    wait_for(lambda: bounds(adb, "已在本机生效"), "saved across process stop")
    open_moves()
    tap("撤销移动")
    wait_for(lambda: bounds(adb, "已撤销这批移动"), "undo")
    move()
    print("PASS offline review, back, restart, undo and move again", flush=True)
    with windows_host(root, args.host, port=port) as (guest, _):
        client.base = guest.base

        def matches():
            rows = client.call(ROUTE+"/copies", "POST", dict(owner=data["owner"], items=files))["items"]
            return len(rows) == 3 and all(r["groups"] == [dest] for r in rows)

        tap_control(adb, "text", "同步进度与笔记")
        wait_for(matches, "all songs in destination only", 45)
        print("PASS restored service sees original IDs only in new folder", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--apk", type=Path, required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
