"""Exercise the chapter display on a dedicated portrait Android emulator."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_issue_art import volumes


def exercise(root, args):
    adb = install_emulator_apk(args)
    volumes(root)
    with windows_host(root, args.host, setup=True) as (guest, code):
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        account = dict(name="mobile", password=secrets.token_hex(10))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=90)["failed"]
        chapters = client.call("/comic-series")[0]["chapters"]
        path = "/books/" + chapters[5]["book"]
        client.call(path+"/progress", "PUT", dict(page=0, imageY=1500, revision=0))
        enter_room(adb, origin)
        sign_in(adb, account)

        def find(text):
            return any(text in n.get("text", "") for n in controls(adb))

        def tap(text):
            tap_control(adb, "text", text)

        wait_for(lambda: find("漫画选项"), "home")
        def choice():
            return client.call("/comic-series?gallery=1")[0]["jacket"]["book"]

        tap("漫画选项")
        tap("我的封面")
        wait_for(lambda: find("第006话") and find("保存封面"), "personal cover")
        tap("下一张封面")
        wait_for(lambda: find("本话共 2 页") and find("第007话"), "decoded preview")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: not find("保存封面"), "cancel preview")
        assert choice() is None
        tap("漫画选项")
        tap("我的封面")
        tap("下一张封面")
        wait_for(lambda: find("本话共 2 页") and find("第007话"), "second preview")
        tap("保存封面")
        wait_for(lambda: choice() == chapters[6]["book"], "server-side cover")
        enter_room(adb, origin)
        wait_for(lambda: find("漫画选项"), "restart with custom cover")
        tap("漫画选项")
        tap("我的封面")
        wait_for(lambda: find("正在使用这张封面") and find("第007话"), "retained personal choice")
        tap("恢复默认")
        wait_for(lambda: choice() is None and find("漫画选项"), "restore default")
        assert client.call(path)["revision"] == 1
        assert client.call("/books/" + chapters[6]["book"])["revision"] == 0
        print("PASS APK preview, cancel, change cover, restart, reset without reading", flush=True)
        assert not find("全库")
        tap_control(adb, "class", "android.widget.EditText")
        wait_for(lambda: find("全库"), "home search scopes")
        adb("shell", "input", "text", "test")
        # The first Back may be consumed by the on-screen keyboard.
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        if find("全库"):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("漫画选项") and not find("全库"), "home search Back")
        assert not any("test" in n.get("text", "") for n in controls(adb)
                       if n.get("class") == "android.widget.EditText")
        print("PASS home search opens on focus and Back restores the same page", flush=True)
        tap("漫画选项")
        wait_for(lambda: find("每组八话"), "display controls")
        tap("每组八话")
        wait_for(lambda: find("下一组选话"), "group controls")
        tap("漫画选项")
        tap("显示预览图")
        enter_room(adb, origin)
        wait_for(lambda: find("下一组选话"), "grouped display after restart")
        assert client.call(path)["revision"] == 1
        tap("漫画选项")
        tap("显示预览图")
        tap("选话，共 11 话")
        wait_for(lambda: find("定位上次"), "full directory")
        tap("分话预览")
        tap("分话预览")
        tap("定位上次")
        wait_for(lambda: find("上次") and find("第006话"), "current issue")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("漫画选项") and not find("定位上次"), "directory Back")
        assert client.call(path)["revision"] == 1
        tap("继续阅读")
        wait_for(lambda: find("单页"), "continue strip")
        assert client.call(path)["imageY"] == 1500
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("漫画选项"), "back on home")
        print("PASS APK display controls, cold restart, original PDF anchor and Back")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True, help="Disposable Android emulator serial")
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as directory:
        exercise(Path(directory).resolve(), parser.parse_args())
