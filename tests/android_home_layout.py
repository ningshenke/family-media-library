"""Drive the real WebView home editor on a disposable phone emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home import prepare, seed


def exercise(directory, args):
    adb = install_emulator_apk(args)
    film = prepare(directory, args.ffmpeg.resolve(), illustrated=True)

    def tap(label):
        def locate():
            return next((node.get("bounds") for node in controls(adb)
                         if label in (node.get("text"), node.get("content-desc"))
                         and node.get("enabled") == "true"), None)
        left, top, right, bottom = map(int, re.findall(r"\d+", wait_for(locate, label)))
        adb("shell", "input", "tap", str((left+right)//2), str((top+bottom)//2))

    with windows_host(directory, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        seed(client, film)
        book = next(b for b in client.call("/books") if b["title"] == "青鸟")
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        tap("详情 · 山河纪行")
        tap("关闭影片详情")
        tap("最近使用")
        tap("整理首页")
        tap("置顶 · 青鸟")
        tap("隐藏 · 山河纪行")
        tap("保存")

        def layout():
            return client.call("/me/home-layout")["layout"]

        expected = dict(order=[], pinned=["books/"+book["id"]], hidden=["file/"+film])
        wait_for(lambda: layout() == expected, "persisted pin and hidden work")
        enter_room(adb, origin)
        tap("最近使用")
        tap("整理首页")
        tap("已隐藏 1")
        tap("恢复 · 山河纪行")
        tap("保存")
        wait_for(lambda: layout() == dict(expected, hidden=[]), "restore while keeping the pin")
        assert client.call("/books/" + book["id"])["revision"] == 1
        assert client.call("/videos")[0]["progress"]["positionMs"] == 7000
        print("PASS WebView secondary movie details, pin, hide, process restart, restore and untouched reading/video positions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
