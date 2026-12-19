"""Pin a title outside Recent using the signed APK in an isolated emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home_history import COMPACT, expand, seed


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        def locate():
            return next((node.get("bounds") for node in controls(adb)
                         if label in (node.get("text"), node.get("content-desc"))
                         and node.get("enabled") == "true"), None)
        press(wait_for(locate, label))

    def press(bounds):
        x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", dict(name="other", password=secrets.token_hex(12)))
    titles, _ = seed(root, 380, 114)
    key, title = titles[61]
    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base
        before = expand(client.call(COMPACT))
        assert before["historyPartial"] and key not in {b["id"] for b in before["books"]}
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, login)
        tap("最近使用")
        tap("整理首页")

        def field():
            return next((node.get("bounds") for node in reversed(controls(adb))
                         if node.get("class") == "android.widget.EditText"), None)
        press(wait_for(field, "history search"))
        adb("shell", "input", "text", "000061")
        tap("置顶 · " + title)
        tap("保存")
        wait_for(lambda: client.call("/me/home-layout")["layout"]["pinned"] == ["books/"+key], "pin")
        enter_room(adb, origin)
        wait_for(lambda: any(title in n.get("text", "") for n in controls(adb)), "pin after restart")
        tap("继续阅读")
        wait_for(lambda: any("林间来信" in n.get("text", "") for n in controls(adb)), "correct body")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any(n.get("text") == "最近使用" for n in controls(adb)), "return to home")
        print("PASS Android older title search, pin, restart, read and system Back")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
