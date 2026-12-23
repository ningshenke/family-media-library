"""Cross-album downloaded audio, with a signed APK and a disposable portrait emulator only."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from audio_uploads import sample
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def bounds(adb, label):
    for n in controls(adb):
        if (n.get("text") or n.get("content-desc") or "").strip().startswith(label):
            x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
            if right > x and bottom > y:
                return x, y, right, bottom


def exercise(root, args):
    adb = install_emulator_apk(args)
    for i, title in enumerate(["01清风", "02细雨", "03归途"]):
        folder = root / ("music/专辑"+str(i+1))
        folder.mkdir(parents=True)
        (folder / (title+".wav")).write_bytes(sample(71+i))

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 12)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def playing(title):
        session = adb("shell", "dumpsys", "media_session")
        return "PLAYING(3)" in session and any(title in line and "description=" in line
                                               for line in session.splitlines())

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        admin.call("/music/scan", "POST")
        data = admin.call(ROUTE)
        songs = [dict(id=i["id"], kind="music") for i in data["files"] if "细雨" not in i["title"]]
        assert len(songs) == 2
        change(admin, ROUTE, data, op="create", category="folder", name="出门", files=songs)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds(adb, "我的书架"), "signed in")
        enter_room(adb, origin, offline=True)
        tap("离线影音")
        tap("查找可下载内容")
        adb("shell","input","swipe","530","1780","530","620","400")
        for title in ["01清风", "02细雨", "03归途"]:
            tap(title)
        tap("下载所选")
        wait_for(lambda: bounds(adb, "所选影音已下载"), "complete downloads")
        tap("← 离线书房")
        wait_for(lambda: bounds(adb, "本机分组"), "online group")
    # Stop the host and launch the installed copy from a cold start.
    enter_room(adb, origin, offline=True)
    tap("按标签或虚拟文件夹浏览下载")
    tap("出门")
    tap("分组连播")
    tap("从第 1 项开始")
    wait_for(lambda: playing("清风"), "first album")
    adb("shell", "input", "keyevent", "KEYCODE_SLEEP")
    try:
        adb("shell", "cmd", "media_session", "dispatch", "next")
        wait_for(lambda: playing("归途"), "second album in folder")
        adb("shell", "cmd", "media_session", "dispatch", "pause")
    finally:
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
        adb("shell", "wm", "dismiss-keyguard")
    enter_room(adb, origin, offline=True)
    tap("按标签或虚拟文件夹浏览下载")
    tap("出门")
    tap("分组连播")
    wait_for(lambda: bounds(adb, "从第 2 项开始"), "resume second album")
    print("PASS signed APK, cold offline playlist, screen-off cross-album skip, persisted starting point")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
