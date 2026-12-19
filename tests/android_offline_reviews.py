"""Write an offline review with the signed app while its fixture server is stopped."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        def find():
            return next((n.get("bounds") for n in controls(adb) if label in (
                n.get("text", "").strip(), n.get("content-desc", "").strip()) and n.get("enabled") == "true"), None)
        left, top, right, bottom = map(int, re.findall(r"\d+", wait_for(find, label)))
        adb("shell", "input", "tap", str((left+right)//2), str((top+bottom)//2))

    def visible(label):
        return any(label in n.get("text", "") for n in controls(adb))

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, account)
        client.call(path+"/review", "PUT", dict(body="初读", revision=0))
        port = urlsplit(guest.base).port
        origin = "http://10.0.2.2:" + str(port)
        enter_room(adb, origin)
        sign_in(adb, account)
        for label in ("打开《山海夜航》", "工具", "下载到本机", "开始下载"):
            tap(label)
        wait_for(lambda: visible("打开《山海夜航》"), "download")
    enter_room(adb, origin, offline=True)
    for label in ("离线笔记", "书评", "初读 编辑书评"):
        tap(label)
    wait_for(lambda: visible("本机书评"), "review editor")
    adb("shell", "input", "keyevent", "KEYCODE_MOVE_END")
    adb("shell", "input", "text", "Offline")
    if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
    tap("保存到本机")
    wait_for(lambda: visible("待同步"), "queued review")
    enter_room(adb, origin, offline=True)
    tap("离线笔记")
    tap("书评")
    wait_for(lambda: visible("初读Offline"), "saved review after cold restart")
    print("PASS APK cold restart with offline edits", flush=True)
    with windows_host(root, args.host, port=port) as (guest, _):
        client.base = guest.base
        wait_for(lambda: client.call(path+"/review")["body"] == "初读Offline", "reconnection", 90)
        assert client.call(path+"/review")["revision"] == 2
        print("PASS automatic review sync on reconnect")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
