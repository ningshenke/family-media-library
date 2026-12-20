"""Check a five-issue handoff and offline cold start on a dedicated phone emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(directory, args):
    adb = install_emulator_apk(args)
    if args.ffmpeg:
        from windows_home import prepare as mixed_library, seed
        from windows_mixed_shortcuts import add_second
        film = mixed_library(directory, args.ffmpeg.resolve(), illustrated=True)
    else:
        prepare(directory, count=60)

    def visible(value):
        return any(value in (n.get("text"), n.get("content-desc")) for n in controls(adb))

    def wait_tap(value):
        def location():
            for item in controls(adb):
                if value in (item.get("text"), item.get("content-desc")):
                    return item.get("bounds")
        tap(wait_for(location, value))

    def tap(bounds):
        left, top, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((left+right)//2), str((top+bottom)//2))

    with windows_host(directory, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        if args.ffmpeg:
            seed(client, film)
            path = add_second(directory, client, count=60, current=46)
        else:
            assert not client.call("/books/scan", "POST", timeout=90)["failed"]
            group, = client.call("/comic-series")
            path = {c["number"]: "/books/" + c["book"] for c in group["chapters"]}
            client.call(path[46]+"/progress", "PUT", dict(page=1, revision=0))
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        if args.ffmpeg:
            wait_tap("阅读，切换续读和续播")
            wait_tap("切换到音乐")
            wait_tap("音乐，切换续读和续播")
            wait_tap("切换到阅读")
            wait_tap("我的")
            wait_tap("外观与布局")
            wait_tap("常规")
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            wait_for(lambda: visible("下载 46–50 话，确认后下载"), "classic shortcuts")
            wait_tap("我的")
            wait_tap("外观与布局")
            wait_tap("简洁")
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            wait_for(lambda: visible("阅读，切换续读和续播"), "back to mixed home")
            assert not visible("下载 46–50 话，确认后下载")
            wait_tap("第 46 话 · 第 2 / 3 页，全套进度")
            print("PASS phone home style, system Back and folded comic actions", flush=True)
        wait_tap("下载 46–50 话，确认后下载")
        wait_for(lambda: any("已选 5 项 · 第 46–50 话" in n.get("text", "") for n in controls(adb)), "preview")
        tap_control(adb, "text", "下载所选")
        wait_for(lambda: visible("漫画已下载 5 项。"), "five comics", 60)
        wait_tap("补第 51 话")
        wait_for(lambda: any("已选 1 项 · 第 51 话" in n.get("text", "") for n in controls(adb)), "single issue")
        tap_control(adb, "text", "下载所选")
        wait_for(lambda: visible("漫画已下载 1 项。"), "fill one issue", 60)
        enter_room(adb, origin)
        if args.ffmpeg:
            wait_tap("第 46 话 · 第 2 / 3 页，全套进度")
        wait_for(lambda: visible("下载 52–56 话，确认后下载"), "next batch", 45)
        if not args.ffmpeg:
            wait_tap("已存 6 话")
            wait_for(lambda: any("第051话" in n.get("text", "") and "本机已下载" in n.get("text", "")
                                 for n in controls(adb)), "last issue across the 48/49 boundary")
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            wait_for(lambda: visible("已存 6 话"), "closed download list")
        assert client.call(path[46])["revision"] == 1
        assert all(client.call(path[n])["revision"] == 0 for n in range(47, 56))
        print("PASS APK preview across groups, download and next range after restart", flush=True)
        # The WebView accessibility tree also reports controls behind the
        # fixed bottom navigation. Scroll before using their screen bounds.
        if not args.ffmpeg:
            adb("shell", "input", "swipe", "600", "1760", "600", "1060", "480")
        wait_tap("离线读第 46 话")
        wait_for(lambda: visible("2 / 3 页"), "open completed copy directly from home")
        assert any("第046话" in n.get("text", "") for n in controls(adb))
        print("PASS read downloaded issue 46 at page 2 from home", flush=True)
        enter_room(adb, origin)
        if args.ffmpeg:
            wait_tap("第 46 话 · 第 2 / 3 页，全套进度")
        wait_for(lambda: visible("下载 52–56 话，确认后下载"), "home after local read")

        def number_field():
            fields = [n for n in controls(adb) if n.get("class") == "android.widget.EditText"]
            return fields[-1].get("bounds") if fields else None

        tap(wait_for(number_field, "number field"))
        adb("shell", "input", "text", "55")
        adb("shell", "input", "keyevent", "KEYCODE_ENTER")
        wait_for(lambda: visible("1 / 3"), "jump from home")
        assert visible("第055话")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: client.call(path[55])["revision"] > 0, "correct issue")
        assert client.call(path[46])["revision"] == 1
        print("PASS direct numeric jump, Back and original position", flush=True)

    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible("补第 52 话"), "first missing issue after cold start")
    wait_tap("离线选话")
    wait_tap("49–51")
    tap_control(adb, "text", "第050话", button=True)
    wait_for(lambda: visible("1 / 3 页"), "read downloaded last issue offline")
    assert any("第050话" in n.get("text", "") for n in controls(adb))
    print("PASS cold offline page with the temporary server stopped")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, help="Add a second series and media to the home page")
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
