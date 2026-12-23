"""Verify the offline editing across tags and folders in a signed APK on a disposable emulator."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import sign_in, wait_for
from android_group_downloads import bounds
from android_session import enter_room, install_emulator_apk, tap_control
from audio_uploads import sample
from windows_offline_strip import landscape
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    adb = install_emulator_apk(args)
    for n, title in enumerate(["01清风", "02细雨", "03归途"]):
        folder = root / ("music/专辑"+str(n+1))
        folder.mkdir(parents=True)
        (folder / (title+".wav")).write_bytes(sample(71+n))
        (folder / "cover.png").write_bytes(landscape(n+2))

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 35)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        client.call("/music/scan", "POST")
        data = client.call(ROUTE)
        files = [dict(id=i["id"], kind="music") for i in data["files"]]
        assert len(files) == 3
        for name, kind, entries in [("出门", "folder", files), ("夜航", "folder", files[:1]),
                                    ("旅途", "tag", files[1:])]:
            data = change(client, ROUTE, data, op="create", category=kind, name=name, files=entries)
        ids = {g["name"]: g["id"] for g in data["groups"]}
        port = urlsplit(guest.base).port
        origin = "http://10.0.2.2:" + str(port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds(adb, "我的书架"), "signed in")
        for label in ("我的", "我的文件", "虚拟文件夹", "出门", "下载本组", "开始下载"):
            tap(label)
        wait_for(lambda: bounds(adb, "分组下载完成"), "downloads", 45)
        print("PASS signed APK downloaded three albums", flush=True)

    def editor():
        tap("整理分组")
        tap("批量整理")
        wait_for(lambda: bounds(adb, "选择文件"), "file picker")

    def batch(back=False):
        tap("全选结果")
        tap("选择分组")
        tap("加入虚拟文件夹「夜航」")
        tap("移出虚拟文件夹「出门」")
        tap("加入标签「旅途」")
        tap("核对更改")
        wait_for(lambda: bounds(adb, "加入 3 项 · 移出 3 项"), "deduplicated changes")
        if back:
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            wait_for(lambda: bounds(adb, "3 个文件 · 3 个分组"), "retained edits on back")
            tap("核对更改")
        tap("确认保存")
        wait_for(lambda: bounds(adb, "已在本机生效"), "offline queue")

    enter_room(adb, origin, offline=True)
    editor()
    batch(back=True)
    enter_room(adb, origin, offline=True)
    editor()
    tap("撤销上批")
    tap("确认撤销")
    wait_for(lambda: bounds(adb, "已撤销上批整理"), "undo")
    editor()
    batch()
    print("PASS disconnected batch, Android back, cold restart with undo, selection again", flush=True)
    with windows_host(root, args.host, port=port) as (guest, _):
        client.base = guest.base

        def matches():
            rows = client.call(ROUTE+"/copies", "POST", dict(owner=data["owner"], items=files))["items"]
            return len(rows) == 3 and all(set(r["groups"]) == {ids["夜航"], ids["旅途"]} for r in rows)

        tap_control(adb, "text", "同步进度与笔记")
        wait_for(matches, "each original song has both memberships", 45)
        print("PASS three original song IDs, two exact groups per song at server", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--apk", type=Path, required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
