"""Check the release APK's offline film picker on a disposable emulator."""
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

    def find(prefix):
        for n in controls(adb):
            label = n.get("text") or n.get("content-desc") or ""
            if (prefix and label.startswith(prefix)) or (not prefix and n.get("class") == "android.widget.EditText"):
                return n.get("bounds")

    def tap(prefix):
        bounds = wait_for(lambda: find(prefix), prefix or "search field")
        x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, episodes, _, _ = seed_catalog(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap("")
        adb("shell", "input", "text", "S01E02")
        adb("shell", "input", "keyevent", "KEYCODE_ENTER")
        tap("选集 ·")
        wait_for(lambda: find("播放 · 第 1 季 第 2 集"), "specific episode")
        tap("选集下载")
        wait_for(lambda: find("下载 1 份"), "one preselected file")
        tap_control(adb, "text", "第 2 季")
        tap("第 2 季 第 2 集")
        tap("已选 2 份")
        assert find("第 1 季 第 2 集") and find("第 2 季 第 2 集")
        tap("下载 2 份")
        wait_for(lambda: find("所选影音已下载"), "completed transfer", seconds=50)
        positions = [client.call("/videos?id=" + v["id"])[0]["progress"]["positionMs"] for v in episodes]
        assert positions == [3200, 0, 17000, 0]
        print("PASS exact search hit, cross-season selection, review and download", flush=True)
    # Stop the fixture server before a cold start from Android's offline entry.
    enter_room(adb, "", offline=True)
    wait_for(lambda: find("群山来信"), "downloaded series")
    tap("选集")
    wait_for(lambda: find("2 第 1 季 · 第 2 集"), "first downloaded episode")
    tap("2 第 2 季 · 第 2 集")
    wait_for(lambda: find("第 2 季 · 第 2 集"), "correct episode playing")

    def advancing():
        return any(re.search(r"0:(?!00)\d\d / 0:48", n.get("text") or n.get("content-desc") or "")
                   for n in controls(adb))

    wait_for(advancing, "offline video time")
    tap_control(adb, "text", "选集")
    tap("2 第 1 季 · 第 2 集")
    wait_for(lambda: find("第 1 季 · 第 2 集"), "offline player changed seasons")
    wait_for(advancing, "second offline episode advancing")
    print("PASS cold offline playback and switching seasons after process and server shutdown")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
