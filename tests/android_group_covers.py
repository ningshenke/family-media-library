"""Verify choosing and restoring personal directory covers in a signed APK on a disposable emulator."""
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
from windows_organizer_all import ROUTE, change, route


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
        group = change(client, ROUTE, data, op="create", category="folder", name="出门",
                       files=files)["groups"][0]["id"]
        expected = next(i["id"] for i in data["files"] if i["title"] == "02细雨")

        def cover():
            return client.call(route(space="folder"))["groupCovers"][str(group)]

        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds(adb, "我的书架"), "signed in")

        def editor():
            for label in ("我的", "我的文件", "虚拟文件夹", "出门", "封面"):
                tap(label)

        editor()
        tap("指定文件")
        # WebView may omit newly revealed rows from the automation tree until
        # touched. In this three-track fixture the middle row sits halfway
        # between the hint and footer after allowing for search and paging.
        def choices():
            dialog = bounds(adb, "分组封面")
            if dialog and dialog[3] - dialog[1] > 0.62 * int(adb("shell", "wm", "size").split("x")[-1]):
                return dialog

        left, top, right, bottom = wait_for(choices, "expanded picker")
        if bounds(adb, "02细雨"):
            tap("02细雨")
        else:
            adb("shell", "input", "tap", str((left+right)//2), str(top+(bottom-top)*5//7))
        wait_for(lambda: bounds(adb, "已选 · 02细雨"), "selection before saving")
        tap("保存封面")
        wait_for(lambda: cover().get("mode") == "pick", "chosen cover")
        assert cover()["member"]["id"] == expected
        print("PASS installed APK chose a specific track for a folder", flush=True)
        enter_room(adb, origin)
        wait_for(lambda: bounds(adb, "我的书架"), "home after restart")
        editor()
        wait_for(lambda: bounds(adb, "已选 · 02细雨"), "saved selection")
        tap("仅图标")
        tap("保存封面")
        wait_for(lambda: cover() == {"mode": "icon"}, "icon only")
        tap("封面")
        tap("自动选取")
        tap("保存封面")
        wait_for(lambda: cover().get("mode") == "auto", "automatic choice")
        print("PASS restart, icon only and automatic choice", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--apk", type=Path, required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
