"""Exercise group audiobook playback with the installed APK and Android media session."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from group_listening import album, point, prepare, setup
from windows_comic_upgrade import windows_host


def exercise(root, args):
    prepare(root)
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

    def playing(title, state="PLAYING(3)"):
        session = adb("shell", "dumpsys", "media_session")
        return state in session and any(
            title in line and "description=" in line for line in session.splitlines())

    def key(name):
        adb("shell", "input", "keyevent", "KEYCODE_"+name)

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, (first, _, second, last), _, _ = setup(guest, code, account)
        enter_room(adb, "http://10.0.2.2:"+str(urlsplit(guest.base).port))
        sign_in(adb, account)
        wait_for(lambda: bounds("我的书架"), "signed in")

        album(client, second).call("/listen", "PUT", point(second, 12000, 0))
        for label in ("我的", "我的文件", "虚拟文件夹", "散步", "按组播放", "开始连听"):
            tap(label)
        wait_for(lambda: playing("故事1"), "start first work")
        key("SLEEP")
        try:
            wait_for(lambda: playing("故事1"), "screen off")
            adb("shell", "cmd", "media_session", "dispatch", "next")
            wait_for(lambda: playing("故事3"), "skip unselected chapter and resume second work")
            time.sleep(1.5)
            adb("shell", "cmd", "media_session", "dispatch", "pause")
        finally:
            key("WAKEUP")
            adb("shell", "wm", "dismiss-keyguard")

        def progress(item):
            return album(client, item).call("/listen")["progress"]

        wait_for(lambda: progress(second)["positionMs"] > 12500, "resume offset and pause checkpoint")
        saved = progress(second)
        assert saved["chapter"] == second["id"]
        assert progress(first)["chapter"] == first["id"]
        print("PASS Android native screen-off cross-work playback, resume and per-work checkpoints")
        enter_room(adb, "http://10.0.2.2:"+str(urlsplit(guest.base).port))
        wait_for(lambda: playing("故事3", "PAUSED(2)"), "recover paused chapter", 25)
        adb("shell", "cmd", "media_session", "dispatch", "play")
        wait_for(lambda: playing("故事3"), "resume recovered chapter")
        adb("shell", "cmd", "media_session", "dispatch", "next")
        wait_for(lambda: playing("故事4"), "next in recovered list")
        adb("shell", "cmd", "media_session", "dispatch", "pause")
        wait_for(lambda: progress(last)["chapter"] == last["id"], "new position after restart")
        print("PASS Android cold restart paused on second work, resume and next in recovered list")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
