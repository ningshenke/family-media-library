"""Use a signed APK and stop only the test server, keeping the emulator connected."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(text):
        tap_control(adb, "text", text)

    def visible(text):
        return any(node.get("text") == text for node in controls(adb))

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, account)
        port = urlsplit(guest.base).port
        origin = "http://10.0.2.2:" + str(port)
        enter_room(adb, origin)
        sign_in(adb, account)
        tap("打开《山海夜航》")
        tap("开始阅读")
        tap("工具")
        tap("下载到本机")
        tap("开始下载")
        wait_for(lambda: visible("离线阅读"), "offline copy")
        print("PASS downloaded signed APK fixture", flush=True)
        initial = client.call(path)
        assert initial["page"] == 0 and initial["offset"] == 0

    enter_room(adb, origin, offline=True)
    tap("打开《山海夜航》")
    tap("工具")
    wait_for(lambda: visible("阅读工具"), "local reading tools")
    tap("离线朗读")
    wait_for(lambda: visible("后台朗读"), "local speech controls")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: not visible("阅读工具") and visible("排版"), "return to page")
    tap("排版")
    tap("翻页")
    tap("左手")
    tap("专注阅读")
    width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])
    adb("shell", "input", "tap", str(width // 7), str(height // 2))
    time.sleep(.8)
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("排版"), "local page")
    print("PASS offline after process restart while server stopped", flush=True)

    with windows_host(root, args.host, port=port) as (guest, _):
        assert guest.base == client.base
        wait_for(lambda: client.call(path)["offset"] > 0, "reconnect without network change", seconds=78)
        saved = client.call(path)
        assert saved["page"] == 0 and saved["revision"] > initial["revision"]
        print("PASS automatic recovery to text offset", saved["offset"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True, help="Disposable Android emulator")
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
