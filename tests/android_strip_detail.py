"""Measure line contrast on a disposable portrait Android emulator, then resume."""
import argparse
from io import BytesIO
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
from urllib.parse import urlsplit

from PIL import Image

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_strip_detail import long_pages, seed


def exercise(root, args):
    adb = install_emulator_apk(args)
    if args.images:
        from windows_strip_pixels import art
        art(root)
    else:
        long_pages(root)

    def shown(label):
        return any(n.get("text") == label for n in controls(adb))

    def contrast():
        shot = subprocess.check_output([args.adb, "-s", args.serial, "exec-out", "screencap", "-p"], timeout=15)
        frame = Image.open(BytesIO(shot)).convert("RGB")
        w, h = frame.size
        assert 900 <= w <= 1440 and h > w, "use a phone emulator in portrait"
        r, g, b = frame.getpixel((w*4//5, h//2))
        if r < 160 or g > 95 or b > 95:
            return 0
        strip = frame.crop((w//7, h//2, w//3, h//2+1)).convert("L").tobytes()
        return round(sum(abs(a-b) for a, b in zip(strip, strip[1:])) / (len(strip)-1))

    def resume():
        tap_control(adb, "text", "继续阅读")
        wait_for(lambda: shown("单页"), "continuous mode")
        wait_for(lambda: contrast() > 32, "readable alternating one-pixel lines")
        print("Mean neighbouring pixel difference", contrast(), flush=True)

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, paths = seed(guest, code, login)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, login)
        resume()
        tap_control(adb, "text", "缩放画面，当前 100%")
        tap_control(adb, "text", "放大")
        wait_for(lambda: shown("缩放画面，当前 125%"), "zoom")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap_control(adb, "text", "缩放画面，当前 125%")
        tap_control(adb, "text", "适宽")
        time.sleep(.6)
        assert client.call(paths[2])["revision"] == 1
        adb("shell", "input", "swipe", "520", "1260", "520", "770", "780")
        wait_for(lambda: client.call(paths[2])["revision"] > 1, "scroll checkpoint")
        time.sleep(.8)
        saved = client.call(paths[2])
        assert 1100 < saved["imageY"] < 1600, saved["imageY"]
        enter_room(adb, origin)
        resume()
        assert abs(client.call(paths[2])["imageY"]-saved["imageY"]) < 3
        assert all(client.call(paths[i])["revision"] == 0 for i in range(len(paths)) if i != 2)
        print("PASS Android detail on screen, zoom, scroll and restart", flush=True)
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: shown("继续阅读"), "return to library")
        tap_control(adb, "content-desc", "下载漫画")
        tap_control(adb, "text", "整套全选")
        tap_control(adb, "text", "下载所选")
        wait_for(lambda: shown(f"漫画已下载 {len(paths)} 项。"), "complete all issues", 55)

    # Force-stop the app and reopen from APK assets with the fixture server gone.
    enter_room(adb, origin, offline=True)
    tap_control(adb, "text", "阅读 · 第002话")
    wait_for(lambda: shown("单页"), "offline continuous mode")
    wait_for(lambda: contrast() > 32, "offline line contrast")
    print("PASS offline", "CBZ" if args.images else "PDF", "from cold start, mean pixel difference", contrast())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--images", action="store_true", help="Exercise long PNG scans in a CBZ instead of PDF")
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
