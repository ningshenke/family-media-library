"""Check the release APK's cross-season episode finder on a disposable emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_film_search import prepare_catalog, seed_catalog


def exercise(root, args):
    adb = install_emulator_apk(args)
    prepare_catalog(root, args.ffmpeg)
    group = root / "videos" / "群山来信"
    original = (group / "群山来信.S02E01.webm").read_bytes()
    for n in range(3, 37):
        (group / f"群山来信.S02E{n:02}.webm").write_bytes(original + bytes([n]))
    (group / "群山来信.S02E18.特别版.webm").write_bytes(original + b"extra")

    def find(prefix):
        for n in controls(adb):
            label = n.get("text") or n.get("content-desc") or ""
            if label.startswith(prefix):
                return n.get("bounds")

    def tap(prefix):
        bounds = wait_for(lambda: find(prefix), prefix)
        x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, episodes, _, _ = seed_catalog(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap("影视")
        tap_control(adb, "text", "选集《群山来信》", button=True)
        wait_for(lambda: find("继续观看 · 第 2 季 第 1 集"), "resume season")
        tap("选集选项")
        wait_for(lambda: find("在看 1 集"), "watching filter")
        tap("选集选项")

        def lookup(text):
            def field():
                return next((node.get("bounds") for node in reversed(controls(adb))
                             if node.get("class") == "android.widget.EditText"), None)

            bounds = wait_for(field, "episode query")
            x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
            adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))
            adb("shell", "input", "keycombination", "113", "29")
            adb("shell", "input", "text", text)

        lookup("S2E18")
        wait_for(lambda: find("第 2 季 第 18 集 · 群山来信.S02E18.特别版"), "edition choice")
        adb("shell", "input", "keyevent", "KEYCODE_ENTER")
        wait_for(lambda: find("第 2 季 第 18 集 · 群山来信.S02E18.特别版"), "still choosing")
        lookup("S1E2")
        wait_for(lambda: find("第 1 季 第 2 集 · 未看"), "cross-season hit")
        assert all(v["progress"]["revision"] == 0 for v in client.call("/videos") if "S02E18" in v["title"])
        adb("shell", "input", "keyevent", "KEYCODE_ENTER")
        path = "/videos?id=" + episodes[1]["id"]
        wait_for(lambda: client.call(path)[0]["progress"]["positionMs"] > 400, "correct file playing")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("选集《群山来信》"), "return to gallery")
        assert client.call("/videos?id=" + episodes[2]["id"])[0]["progress"]["positionMs"] == 17000
        print("PASS Android long-series options, duplicate choice, cross-season playback and independent positions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
