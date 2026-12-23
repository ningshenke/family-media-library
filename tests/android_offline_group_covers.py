"""Verify the downloaded group gallery in a signed APK on a disposable emulator."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import sign_in, wait_for
from android_group_downloads import bounds
from android_session import enter_room, install_emulator_apk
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
        chosen = next(f for f in files if f["id"] == next(s["id"] for s in data["files"] if s["title"] == "02细雨"))
        data = change(client, ROUTE, data, op="groupCover", group=ids["出门"], mode="pick", file=chosen)
        change(client, ROUTE, data, op="groupCover", group=ids["夜航"], mode="icon")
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
    tap("本机分组")
    wait_for(lambda: bounds(adb, "3 个分组"), "directory after cold restart")
    tap("标签")
    wait_for(lambda: bounds(adb, "1 个分组"), "only one tag")
    tap("旅途")
    wait_for(lambda: bounds(adb, "显示组内的本机文件"), "scope applied")
    tap("本机分组")
    tap("虚拟文件夹")
    wait_for(lambda: bounds(adb, "2 个分组"), "folder directory")
    tap("出门")
    wait_for(lambda: bounds(adb, "显示组内的本机文件"), "folder applied")
    tap("本机分组")
    tap("全部可见文件")
    wait_for(lambda: bounds(adb, "数量按文件计算"), "back to visible files")
    print("PASS cold offline start, tags, folder and back to all copies", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--apk", type=Path, required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
