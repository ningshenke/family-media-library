"""Exercise the signed mobile app's account panel and native Back on a disposable emulator."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host


def exercise(directory, args):
    adb = install_emulator_apk(args)

    def tap(text):
        tap_control(adb, "text", text)

    def visible(text):
        return any(n.get("text") == text for n in controls(adb))

    def back_to_shelf():
        def restored():
            labels = {n.get("text") for n in controls(adb)}
            return {"我的书架", "我的", "收听"} <= labels and "家庭管理员" not in labels

        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(restored, "shelf with pinned audiobooks")

    with windows_host(directory, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        guest.call("/auth/setup", "POST", dict(account, code=code))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        tap("我的")
        wait_for(lambda: visible("家庭管理员"), "member panel")
        tap("外观与布局")
        tap("收听默认打开有声书")
        back_to_shelf()
        print("PASS signed client pinned audiobooks and dismissed account panel with Back", flush=True)
        tap("收听")
        wait_for(lambda: visible("在听"), "pinned audiobook category")
        tap("音乐")
        wait_for(lambda: visible("歌曲"), "music switch")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible("在听"), "Back returns to audiobook category")
        back_to_shelf()
        print("PASS listening shortcut, switch to music and Back to books then home", flush=True)
        for target in ("我的笔记", "我的书签"):
            tap("我的")
            tap(target)
            wait_for(lambda: visible("← 返回书架"), target)
            back_to_shelf()
        print("PASS Android Back returns to shelf from notes and bookmarks", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
