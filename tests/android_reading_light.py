"""Check Android's window owner for active and released novel screen holds."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        tap_control(adb, "text", label, button=label.startswith("继续阅读"))

    def lit():
        state = adb("shell", "dumpsys", "window")
        return any("mHoldScreenWindow=Window{" in line and "dev.readerrs.app.ReadingActivity" in line
                   for line in state.splitlines())

    def key(code):
        adb("shell", "input", "keyevent", "KEYCODE_" + code)

    def visible(label):
        return any(n.get("text") == label for n in controls(adb))

    def start():
        for label in ("排版", "翻页", "自动翻屏", "开始翻屏"):
            tap(label)
        wait_for(lambda: visible("停止自动翻屏"), "timer running")
        wait_for(lit, "foreground novel reader holds screen", seconds=5)

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, account)
        client.call(path+"/progress", "PUT", dict(page=0, offset=0, revision=0))
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        tap("继续阅读《山海夜航》")
        wait_for(lambda: visible("排版"), "book open")
        assert not lit()
        start()
        key("VOLUME_DOWN")
        wait_for(lambda: not lit(), "volume key released display")
        wait_for(lambda: client.call(path)["revision"] > 1, "manual screen saved")
        print("PASS Android automatic screen hold and volume cancellation", flush=True)

        def keep():
            for label in ("排版", "翻页", "阅读亮屏", "15 分钟"):
                tap(label)
            wait_for(lit, "manual hold")
            wait_for(lambda: visible("排版"), "manual reader")

        keep()
        key("VOLUME_DOWN")
        wait_for(lambda: client.call(path)["revision"] > 2, "next page")
        assert lit()
        tap("← 返回书房")
        wait_for(lambda: not lit(), "return to library")
        tap("继续阅读《山海夜航》")
        wait_for(lambda: visible("排版"), "manual reopen")
        assert not lit()
        print("PASS manual hold survives turns, clears on book exit", flush=True)
        start()
        key("HOME")
        wait_for(lambda: not lit(), "Home released display")
        before = client.call(path)["revision"]
        adb("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN",
            "-c", "android.intent.category.LAUNCHER", "-f", "0x10200000", "-n",
            "dev.readerrs.app/.MainActivity")
        wait_for(lambda: visible("排版"), "resume without automatic turns")
        assert not lit() and not visible("停止自动翻屏")
        assert client.call(path)["revision"] == before
        print("PASS Home releases, no restart on foreground", flush=True)
        for label in ("工具", "下载到本机", "开始下载"):
            tap(label)
        wait_for(lambda: visible("打开《山海夜航》"), "download")

    enter_room(adb, origin, offline=True)
    tap("打开《山海夜航》")
    wait_for(lambda: visible("排版"), "offline reader")
    assert not lit()
    keep()
    for label in ("排版", "翻页", "阅读亮屏", "关闭亮屏"):
        tap(label)
    wait_for(lambda: not lit(), "manual offline release")
    start()

    def progress():
        return next((n.get("text") for n in controls(adb)
                     if n.get("text", "").startswith("全书进度 ")), None)

    key("VOLUME_UP")
    wait_for(lambda: not lit(), "offline volume released display")
    previous = wait_for(progress, "previous offline screen")
    key("VOLUME_DOWN")
    wait_for(lambda: progress() not in (None, previous), "offline volume turned forward")
    print("PASS Android offline manual and timed screen holds with host stopped")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
