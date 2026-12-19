"""Exercise group music playback with the installed APK and Android media session."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from music_lists import detail
from windows_comic_upgrade import windows_host
from windows_group_playback import generate, setup


def exercise(root, args):
    generate(root, args.ffmpeg.resolve())
    adb = install_emulator_apk(args)

    def bounds(prefix):
        for node in controls(adb):
            if (node.get("text") or node.get("content-desc") or "").startswith(prefix):
                x, y, r, b = map(int, re.findall(r"\d+", node.get("bounds")))
                if r > x and b > y:
                    return x, y, r, b

    def tap(prefix):
        x, y, r, b = wait_for(lambda: bounds(prefix), prefix, 16)
        adb("shell", "input", "tap", str((x+r)//2), str((y+b)//2))

    def playing(title):
        session = adb("shell", "dumpsys", "media_session")
        return "PLAYING(3)" in session and any(
            title in line and "description=" in line for line in session.splitlines())

    def key(name):
        adb("shell", "input", "keyevent", "KEYCODE_"+name)

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, _, _ = setup(guest, code, account)
        enter_room(adb, "http://10.0.2.2:"+str(urlsplit(guest.base).port))
        sign_in(adb, account)
        wait_for(lambda: bounds("我的书架"), "signed in")

        for label in ("我的", "我的文件", "虚拟文件夹", "星期六", "连读 / 播放"):
            tap(label)
        tap("播放内容")
        tap("音乐 · 2 首")
        tap("开始播放")
        wait_for(lambda: playing("林间"), "first song in the folder")
        assert [row["title"] for row in detail(client)["tracks"]] == ["林间", "潮声"]
        key("SLEEP")
        try:
            wait_for(lambda: playing("林间"), "screen off playback")
            adb("shell", "cmd", "media_session", "dispatch", "next")
            wait_for(lambda: playing("潮声"), "cross-album transition")
            adb("shell", "cmd", "media_session", "dispatch", "pause")
        finally:
            key("WAKEUP")
            adb("shell", "wm", "dismiss-keyguard")
        key("BACK")
        wait_for(lambda: bounds("连读 / 播放"), "return to folder")
        print("PASS Android group queue, screen-off cross-album playback, system Back")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
