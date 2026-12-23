"""Return to the last screen of a downloaded TXT in a signed emulator build."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import sign_in, wait_for
from android_group_downloads import bounds
from android_session import enter_room, install_emulator_apk
from reading_breaks import prepare
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    adb = install_emulator_apk(args)

    def touch(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 15)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def key(name):
        adb("shell", "input", "keyevent", "KEYCODE_" + name)

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, login)
        detail = client.call(path)
        end = len(detail["pageUnits"]) - 1
        client.call(path + "/progress", "PUT", dict(page=end, offset=detail["pageUnits"][end]-65,
                                                       revision=detail["revision"]))
        data = client.call(ROUTE)
        files = [dict(id=i["id"], kind="books") for i in data["files"]]
        change(client, ROUTE, data, op="create", category="folder", name="河畔", files=files)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, login)
        wait_for(lambda: bounds(adb, "继续阅读《春光》"), "signed in")
        for label in ("我的", "我的文件", "虚拟文件夹", "河畔", "下载本组", "开始下载"):
            touch(label)
        wait_for(lambda: bounds(adb, "分组下载完成"), "download", 75)
        print("PASS signed APK downloaded TXT with a position inside the last chapter", flush=True)

    enter_room(adb, origin, offline=True)
    touch("封面网格")
    touch("打开《春光》")
    touch("全书进度")
    wait_for(lambda: bounds(adb, "本屏已到全书末尾"), "last screen notice")
    key("BACK")
    wait_for(lambda: bounds(adb, "排版"), "reader")
    key("VOLUME_UP")
    touch("全书进度")
    wait_for(lambda: bounds(adb, "跳转"), "previous screen")
    assert not bounds(adb, "本屏已到全书末尾")
    key("BACK")
    wait_for(lambda: bounds(adb, "排版"), "reader")
    key("VOLUME_DOWN")
    touch("全书进度")
    wait_for(lambda: bounds(adb, "本屏已到全书末尾"), "return to last screen")
    print("PASS offline cold start, end notice, previous and next by volume keys")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
