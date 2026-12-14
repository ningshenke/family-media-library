"""Check the visible mini-player cover against the active Android Media3 item."""
import argparse
from io import BytesIO
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
from urllib.parse import urlsplit

from PIL import Image

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from windows_comic_upgrade import windows_host
from windows_embedded_art import prepare, scan


def exercise(root, args):
    adb = install_emulator_apk(args)
    prepare(root, args.ffmpeg)

    def bounds(prefix):
        for n in controls(adb):
            label = n.get("text") or n.get("content-desc") or ""
            if (prefix and label.startswith(prefix)) or (not prefix and n.get("class") == "android.widget.EditText"):
                x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
                if right > x and bottom > y:
                    return x, y, right, bottom

    def tap(prefix):
        x, y, r, b = wait_for(lambda: bounds(prefix), prefix or "search")
        adb("shell", "input", "tap", str((x+r)//2), str((y+b)//2))

    def session(title, state):
        info = adb("shell", "dumpsys", "media_session")
        return state in info and any(title in line and "description=" in line for line in info.splitlines())

    def badge(title, index, tone):
        name = f"打开播放器 · {title} · 队列 {index}/3"
        x, y, _, bottom = wait_for(lambda: bounds(name), name)
        # Read the actual rendered mini-player, excluding the adjacent title.
        def pixels():
            raw = subprocess.check_output([args.adb, "-s", args.serial, "exec-out", "screencap", "-p"], timeout=15)
            screen = Image.open(BytesIO(raw)).convert("RGB")
            side = bottom-y
            region = screen.crop((x, y, x+side, bottom))
            def matches(color):
                return sum(n for n, rgb in region.getcolors(side*side)
                           if max(abs(a-b) for a, b in zip(color, rgb)) < 16)
            blue = matches((25, 71, 119))
            orange = matches((212, 81, 37))
            if tone is None:
                return not blue and not orange
            return (blue if tone=="blue" else orange) > side*side*.04
        wait_for(pixels, "cover of "+title, 12)
        print("PASS mini", title, index, tone, flush=True)

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        scan(guest, code, account)
        enter_room(adb, "http://10.0.2.2:"+str(urlsplit(guest.base).port))
        sign_in(adb, account)
        tap("")
        adb("shell", "input", "text", "Radio")
        adb("shell", "input", "keyevent", "KEYCODE_ENTER")
        tap("01 Dawn")
        wait_for(lambda: session("01 Dawn", "PLAYING(3)"), "native song")
        adb("shell", "cmd", "media_session", "dispatch", "pause")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        badge("01 Dawn", 1, "blue")
        for name, index, tone in [("02 Twilight", 2, "orange"), ("03 Night", 3, None)]:
            tap("下一首")
            wait_for(lambda: session(name, "PAUSED(2)"), "paused switch to "+name)
            badge(name, index, tone)
        tap("停止播放")
        wait_for(lambda: not bounds("迷你播放器"), "player closed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
