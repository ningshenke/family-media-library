"""Switch notebook spaces in the installed Android app on a disposable emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from notebook_groups import hide, prepare, setup
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)

    def find(label):
        return next((n for n in controls(adb) if label in (
            n.get("text", "").strip(), n.get("content-desc", "").strip()) and n.get("enabled") == "true"), None)

    def tap(label):
        bounds = wait_for(lambda: (n.get("bounds") if (n := find(label)) is not None else None), label)
        x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def notes(want, skip):
        labels = " ".join(n.get("text", "") for n in controls(adb))
        return want in labels and skip not in labels

    prepare(root)
    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="sample", password=secrets.token_hex(12))
        client, ids, groups = setup(guest, code, login)
        hide(client, ids, groups, True)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap("我的")
        tap("我的笔记")
        for label, show, skip in [("标签 · 山水", "冬雪", "夜渡"), ("隐藏区", "夜渡", "冬雪"),
                                  ("文件夹 · 山水", "秋日", "夜渡")]:
            tap("按文件标签或虚拟文件夹查找笔记")
            tap(label)
            wait_for(lambda: notes(show, skip), label+" entries")
        print("PASS APK notebook distinguishes folder, tag and hidden items")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
