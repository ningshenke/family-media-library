"""Check immediate Back and Home after manual scrolling in the signed client on a disposable emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(directory, args):
    adb = install_emulator_apk(args)

    def tap(text):
        tap_control(adb, "text", text)

    def visible(text):
        return any(n.get("text") == text for n in controls(adb))

    with windows_host(directory, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, account)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("我的书架"), "home shelf")
        tap("阅读")
        wait_for(lambda: visible("排版"), "text toolbar")
        width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])
        x = width // 2

        def swipe_and_key(start, end, key):
            # Send both commands in one shell so ADB overhead cannot hide a lost debounce.
            adb("shell", f"input swipe {x} {height * start // 100} {x} {height * end // 100} 490"
                f" && input keyevent KEYCODE_{key}")

        swipe_and_key(80, 23, "BACK")
        wait_for(lambda: visible("我的书架"), "Back to shelf")
        first = client.call(path)
        assert first["page"] == 0 and first["offset"] > 0
        tap("继续阅读")
        wait_for(lambda: visible("排版"), "reopened text")
        assert client.call(path)["revision"] == first["revision"]
        swipe_and_key(35, 60, "HOME")
        wait_for(lambda: client.call(path)["revision"] > first["revision"], "Home background save")
        second = client.call(path)
        assert second["page"] == 0 and 0 <= second["offset"] < first["offset"]
        enter_room(adb, origin)
        tap("继续阅读")
        wait_for(lambda: visible("排版"), "restart")
        assert client.call(path)["offset"] == second["offset"]
        print("PASS Android swipe, Back, Home and restart", first["offset"], second["offset"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
