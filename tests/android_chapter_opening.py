"""Exercise an isolated chapter opening and volume turn on Android."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_chapter_opening import sample
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)
    width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])

    def visible(label):
        return any(n.get("text") == label for n in controls(adb))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, path = sample(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        # Exercise the separate chapter-opening action in chapter-stop mode.
        for label in ("继续阅读", "排版", "翻页", "章末接读", "收起阅读设置"):
            tap_control(adb, "text", label)
        wait_for(lambda: visible("进入正文"), "opening action")
        assert client.call(path)["revision"] == 1
        for label in ("排版", "专注阅读"):
            tap_control(adb, "text", label)
        wait_for(lambda: visible("进入正文") and not visible("排版"), "focused preview")
        adb("shell", "input", "tap", str(width//2), str(height//2))
        wait_for(lambda: visible("退出专注"), "center tap on the body preview")
        assert client.call(path)["revision"] == 1
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible("排版") and not visible("退出专注"), "normal reading after Back")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")

        def advanced():
            current = client.call(path)
            return current["page"] == 1 and current["offset"] > 0

        wait_for(advanced, "volume key moved into the opening passage")
        assert not visible("进入正文")
        first = client.call(path)
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: client.call(path)["page"] > first["page"], "turn across a storage page")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")

        def returned():
            saved = client.call(path)
            return (saved["page"], saved["offset"]) == (first["page"], first["offset"])

        wait_for(returned, "reverse volume turn restored the first visible character")
        print("PASS Android heading preview, focus tray, volume turns and exact return", flush=True)
        wait_for(lambda: visible("排版"), "returned article drawn before the next key")
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
        wait_for(lambda: client.call(path)["page"] > first["page"], "turn again before restart")
        last = client.call(path)
        # Restart the isolated app process. No in-memory screen history remains.
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        tap_control(adb, "text", "继续阅读")
        # Back exited focus before the original turn. Keep the same viewport
        # for the exact comparison, including the height of the normal dock.
        wait_for(lambda: visible("排版"), "normal reading after restart")
        assert client.call(path)["revision"] == last["revision"]
        adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")
        wait_for(returned, "volume turn after app restart")
        assert client.call(path)["revision"] == last["revision"] + 1
        print("PASS reverse after process restart with one saved position", flush=True)

        if args.resize:
            # Disposable emulator only. Wait for the actual WebView dock
            # to move before sending the next hardware key.
            original = adb("shell", "wm", "size")
            if len(re.findall(r"\d+x\d+", original)) != 1 or adb("shell", "getprop", "ro.kernel.qemu") != "1":
                raise ValueError("Use an emulator with its original screen size")

            def dock_top():
                for control in controls(adb):
                    if control.get("text") == "排版":
                        return int(re.findall(r"\d+", control.get("bounds"))[1])
                return 0

            full_top = wait_for(dock_top, "normal dock before resizing")
            base = client.call(path)
            try:
                adb("shell", "wm", "size", f"{width}x{height - 330}")
                wait_for(lambda: 0 < dock_top() < full_top - 200, "shorter viewport")
                assert client.call(path)["revision"] == base["revision"]
                adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
                wait_for(lambda: client.call(path)["revision"] > base["revision"], "shorter turn")
                short = client.call(path)
                assert (first["page"], first["offset"]) < (short["page"], short["offset"]) < (last["page"], last["offset"])
                adb("shell", "input", "keyevent", "KEYCODE_VOLUME_UP")
                wait_for(returned, "previous screen after shorter turn")
            finally:
                adb("shell", "wm", "size", "reset")
            wait_for(lambda: dock_top() == full_top, "restored viewport")
            adb("shell", "input", "keyevent", "KEYCODE_VOLUME_DOWN")
            wait_for(lambda: client.call(path)["revision"] == base["revision"] + 3, "restored height turn")
            restored = client.call(path)
            assert (restored["page"], restored["offset"]) == (last["page"], last["offset"])
            print("PASS reduced screen fits less, reverse returns and restored height fits original passage")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--resize", action="store_true", help="Temporarily shorten a disposable phone emulator")
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
