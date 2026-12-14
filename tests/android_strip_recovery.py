"""Check online progress recovery after killing a release APK on an emulator."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_strip_recovery import seed


def exercise(root, args):
    adb = install_emulator_apk(args)
    seed(root)
    with windows_host(root, args.host, setup=True) as (guest, code):
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        account = dict(name="mobile", password=secrets.token_hex(10))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert not client.call("/books/scan", "POST")["failed"]
        path = "/books/" + client.call("/comic-series")[0]["chapters"][0]["book"]
        client.call(path+"/progress", "PUT", dict(page=0, imageY=1500, revision=0))
        enter_room(adb, origin)
        sign_in(adb, account)

        def find(text):
            return any(text in n.get("text", "") for n in controls(adb))

        tap_control(adb, "text", "继续阅读")
        wait_for(lambda: find("单页"), "online strip")
        client.call(path+"/progress", "PUT", dict(page=3, imageY=9100, revision=1))
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: find("本机已暂存"), "durable conflict marker")
        assert client.call(path)["revision"] == 2
        enter_room(adb, origin)  # force-stop, cold start, same private session
        label = wait_for(lambda: next((n.get("text") for n in controls(adb)
                                      if "核对进度" in n.get("text", "")), None),
                         "pending position on cold launch")
        assert client.call(path)["imageY"] == 9100
        tap_control(adb, "text", label)
        wait_for(lambda: find("家庭库已有更新"), "explicit choice")
        tap_control(adb, "text", "用本机位置续读")
        wait_for(lambda: find("单页"), "restored strip")
        wait_for(lambda: client.call(path)["revision"] == 3, "one confirmed write")
        saved = client.call(path)
        assert saved["page"] <= 1 and (saved["page"] or saved["imageY"] > 1500)
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("继续阅读"), "back on shelf")
        assert not find("核对进度")
        print("PASS release APK, interrupted progress, cold restart, explicit local resume and Back")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True, help="Disposable Android emulator serial")
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as directory:
        exercise(Path(directory).resolve(), parser.parse_args())
