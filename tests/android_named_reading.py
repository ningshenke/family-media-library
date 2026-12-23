"""Download and resume a named reading list with no recent run."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from group_reading import prepare
from offline_reading_run import endpoint, seed
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        def locate():
            return next((node.get("bounds") for node in controls(adb)
                         if (node.get("text") or node.get("content-desc") or "").startswith(label)
                         and node.get("enabled") == "true"), None)
        press(wait_for(locate, label))

    def press(bounds):
        x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    login = dict(name="sample", password=secrets.token_hex(12))
    prepare(root)
    with windows_host(root, args.host, setup=True) as (guest, code):
        client, files = seed(guest, code, login)
        recent = client.call(endpoint)
        fields = dict(owner=recent["owner"], revision=recent["revision"])
        client.call(endpoint + "/lists", "POST", dict(owner=fields["owner"], change=dict(
            op="save", name="路上读", revision=fields["revision"])))
        client.call(endpoint, "POST", dict(fields, change=dict(op="forget")))
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, login)
        for label in ("我的", "我的文件", "虚拟文件夹", "周末", "下载本组", "开始下载"):
            tap(label)

        def shows(text):
            return any(text in node.get("text", "") for node in controls(adb))

        wait_for(lambda: shows("分组下载完成"), "four downloads", 45)
        wait_for(lambda: shows("本机可读 4 本"), "local books")
        tap_control(adb, "text", "补齐下载", button=True)
        wait_for(lambda: shows("待下载 1 项"), "only one missing")
        wait_for(lambda: shows("2 · 小记2"), "original sequence")
        tap_control(adb, "text", "开始下载", button=True)
        wait_for(lambda: shows("本机可读 5 本"), "five readable files", 45)
        assert client.call("/books/"+files[1]["id"])["revision"] == 0
    enter_room(adb, origin, offline=True)
    tap_control(adb, "text", "打开清单", button=True)
    tap("1　小记1")
    wait_for(lambda: shows("第1篇短文"), "first book")
    adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
    wait_for(lambda: shows("第2篇短文"), "filled book is readable offline")
    adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
    wait_for(lambda: shows("第3篇短文"), "existing book after the gap")
    enter_room(adb, origin, offline=True)
    wait_for(lambda: shows("第 3 / 5 项"), "named position persisted")
    tap_control(adb, "text", "打开清单", button=True)
    wait_for(lambda: shows("路上读"), "correct list after restart")
    print("PASS Android named list, download gap, volume keys, offline position after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
