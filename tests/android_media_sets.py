"""Native downloaded audio, with a signed APK and a disposable portrait emulator only."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlsplit

from PIL import Image

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from audio_uploads import sample
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)
    folder = root / "music/港湾"
    folder.mkdir(parents=True)
    Image.new("RGB",(440,440),"#884755").save(folder/"02细雨.cover.jpg")
    for i, title in enumerate(["01清风", "02细雨", "03归途"]):
        (folder / (title+".wav")).write_bytes(sample(71+i))

    def bounds(label):
        for n in controls(adb):
            if (n.get("text") or n.get("content-desc") or "").startswith(label):
                x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
                if right > x and bottom > y:
                    return x, y, right, bottom

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(label), label, 12)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def playing(title):
        session = adb("shell", "dumpsys", "media_session")
        return "PLAYING(3)" in session and any(title in line and "description=" in line
                                               for line in session.splitlines())

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        admin.call("/music/scan", "POST")
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds("我的书架"), "signed in")
        enter_room(adb, origin, offline=True)
        tap("离线影音")
        tap("查找可下载内容")
        adb("shell","input","swipe","530","1780","530","620","400")
        for title in ["01清风", "02细雨", "03归途"]:
            tap(title)
        tap("下载所选")
        wait_for(lambda: bounds("所选影音已下载"), "complete downloads")
    enter_room(adb, origin, offline=True)
    tap("离线影音")
    wait_for(lambda: bounds("02细雨"), "local tracks without search", 15)
    tap("管理下载 · 01清风")
    wait_for(lambda: bounds("移除下载"), "per-file actions")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: not bounds("移除下载") and bounds("← 离线书房"), "back to local tracks")
    tap("← 离线书房")
    print("PASS cold local catalogue and Android Back from file management", flush=True)
    tap("曲目")
    tap("2 02细雨")
    wait_for(lambda: playing("细雨"), "native offline track")
    adb("shell", "cmd", "media_session", "dispatch", "pause")
    wait_for(lambda: bounds("本地封面 · 港湾"), "cover from downloaded file with server stopped")
    tap("播放")
    wait_for(lambda: playing("细雨"), "play from native control")
    # The changing progress label prevents UIAutomator's idle snapshot during playback.
    adb("shell", "cmd", "media_session", "dispatch", "pause")
    tap("收起播放器")
    wait_for(lambda: bounds("← 离线书房") or bounds("空间管理"), "return from native player", 15)
    if bounds("← 离线书房"):
        tap("← 离线书房")
    tap("空间管理")
    tap("已保护")

    def protected_album():
        labels = [n.get("text") or n.get("content-desc") or "" for n in controls(adb)]
        return sum("后台收听中" in s for s in labels) >= 3

    wait_for(protected_album, "protect all three tracks in the active album", 15)
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: bounds("空间管理"), "shelf after dismissing storage")
    print("PASS paused native album protected from device cleanup", flush=True)
    adb("shell", "cmd", "media_session", "dispatch", "play")
    wait_for(lambda: playing("细雨"), "resume from system control after storage")
    adb("shell", "input", "keyevent", "KEYCODE_HOME")
    adb("shell", "cmd", "media_session", "dispatch", "next")
    wait_for(lambda: playing("归途"), "system transport")
    time.sleep(6)
    enter_room(adb, origin, offline=True)
    tap("后台收听 · 03归途")
    wait_for(lambda: playing("归途"), "last downloaded track after process restart")
    adb("shell", "cmd", "media_session", "dispatch", "pause")
    wait_for(lambda: bounds("默认封面 · 港湾"), "missing artwork does not inherit the previous picture")
    print("PASS signed APK selection, cold playback without the server, next in background and cold resume")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
