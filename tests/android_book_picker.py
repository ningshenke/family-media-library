"""Exercise the chapter shortcut on a disposable Android emulator with a signed APK."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_novel_navigation import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(text):
        tap_control(adb, "text", text)

    def visible(text):
        return any(text in node.get("text", "") for node in controls(adb))

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(14))
        client, path = prepare(guest, code, account)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("青山渡"), "signed in")
        enter_room(adb, origin, offline=True)
        tap("下载书籍")
        tap("从上次位置选 10 章")
        wait_for(lambda: visible("163–172"), "chapter preview")
        print("PASS reading position shortcut", flush=True)
        tap("开始下载")
        wait_for(lambda: visible("已下载第 163–172 页"), "saved pages")
        assert client.call(path)["page"] == 162
    enter_room(adb, origin, offline=True)
    tap("打开《青山渡》")
    wait_for(lambda: visible("暮色沿着石阶"), "downloaded text")
    wait_for(lambda: visible("第163章"), "restored chapter")
    print("PASS cold start with server stopped, page 163 and text", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True, help="Disposable Android emulator")
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
