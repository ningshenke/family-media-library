"""Exercise an isolated reflowable publication with hardware volume turns on Android."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_edition_screens import sample
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)
    def visible(label):
        return any(n.get("text") == label for n in controls(adb))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, path = sample(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap_control(adb, "text", "继续阅读")
        for label in ("工具", "出版排版"):
            tap_control(adb, "text", label)
        wait_for(lambda: visible("专注"), "publication with compact controls")

        def position():
            saved = client.call(path)
            return saved["page"], saved["offset"]

        def key(direction):
            adb("shell", "input", "keyevent", "KEYCODE_VOLUME_" + direction)

        last = client.call(path)["pages"] - 1
        assert position() == (0, 0)
        key("DOWN")
        wait_for(lambda: position() > (0, 0), "first publication screen turn")
        first = position()
        assert first[0] < last
        wait_for(lambda: visible("专注"), "same publication section")
        key("UP")
        wait_for(lambda: position() == (0, 0), "volume up returned to the first line")
        tap_control(adb, "text", "专注")
        wait_for(lambda: not visible("专注"), "expanded publisher layout")
        key("DOWN")
        wait_for(lambda: position() > first, "focus fits more rows")
        assert position()[0] < last
        key("UP")
        wait_for(lambda: position() == (0, 0), "first line in focus")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible("专注"), "ordinary publisher layout")
        key("DOWN")
        wait_for(lambda: position() == first, "normal height recovered the same turn")
        print("PASS Android EPUB volume keys, focus height and return to the same line")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
