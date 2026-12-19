"""Exercise an isolated reflowable publication with hardware volume turns on Android."""
import argparse
from pathlib import Path
import re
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
        client, path = sample(guest, code, login, "horizontal-tb" if args.art else None)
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

        if args.art:
            def illustration(label="渡口插图"):
                for node in controls(adb):
                    if label not in (node.get("text"), node.get("content-desc")):
                        continue
                    box = tuple(map(int, re.findall(r"\d+", node.get("bounds"))))
                    if len(box) == 4 and box[3] - box[1] > 200:
                        return box

            for _ in range(16):
                bounds = illustration()
                # WebView exposes clipped, off-screen art to accessibility.
                # This tall fixture is about six times as high as it is wide.
                if bounds and bounds[3]-bounds[1] > 5*(bounds[2]-bounds[0]):
                    break
                before = position()
                key("DOWN")
                wait_for(lambda: position() > before, "advance to illustration")
            else:
                raise AssertionError("no full illustration screen")
            before = client.call(path)
            x, y, right, bottom = bounds
            adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))
            tap_control(adb, "text", "按宽查看")
            wait_for(lambda: visible("适合屏幕"), "illustration fitted to the screen width")
            # The dialog exposes its named scroll region as one WebView node.
            big = wait_for(lambda: illustration("插图内容"), "illustration viewport")
            assert big[2]-big[0] > right-x
            cx = str((big[2]+big[0])//2)
            adb("shell", "input", "swipe", cx, str(big[3]-80), cx, str(big[1]+90), "350")
            tap_control(adb, "text", "关闭插图")
            wait_for(lambda: visible("专注"), "publication after closing image")
            assert illustration() == bounds and client.call(path)["revision"] == before["revision"]
            key("DOWN")
            wait_for(lambda: position() > (before["page"], before["offset"]), "turn past the picture")
            wait_for(lambda: visible("专注"), "next screen")
            key("UP")
            wait_for(lambda: position() == (before["page"], before["offset"]), "return to illustration")
            assert illustration() == bounds
            print("PASS Android EPUB artwork, width zoom, close, volume turn and original image position")
            return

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
    parser.add_argument("--art", action="store_true", help="Zoom a tall EPUB illustration")
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
