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
        before = client.call("/home?extended=true&works=true")

        def first(prefix):
            items = [n for n in controls(adb) if n.get("text", "").startswith(("继续观看《", "继续收听《", "继续阅读"))]
            if items and items[0].get("text", "").startswith(prefix):
                return items[0].get("bounds")

        tap("只看当前作品")
        wait_for(lambda: any(n.get("text") == "恢复其他续读和续播卡片" for n in controls(adb)), "one card")
        tap("听音乐，切换续读和续播")
        tap("切换到阅读")
        wait_for(lambda: any(n.get("text") == "继续阅读" for n in controls(adb)), "book on its own")
        enter_room(adb, origin)
        tap("恢复其他续读和续播卡片")
        tap("展开续读和续播")
        wait_for(lambda: any(n.get("text") == "继续阅读" for n in controls(adb)), "expanded book actions")
        tap("精简续读和续播")
        wait_for(lambda: any("继续阅读《云海行舟》" in n.get("text", "") for n in controls(adb)),
                 "compact issue shortcut")
        menu = "听音乐，切换续读和续播"
        tap(menu)
        wait_for(lambda: any(n.get("text") == "切换到阅读" for n in controls(adb)), "open picker")
        adb("shell", "input", "keyevent", "4")
        wait_for(lambda: not any(n.get("text") == "切换到阅读" for n in controls(adb)), "Back closes picker")
        tap(menu)
        tap("切换到阅读")
        wait_for(lambda: first("继续阅读"), "reading first")
        tap("接着读，切换续读和续播")
        tap("切换到影视")
        box = wait_for(lambda: first("继续观看《山河纪行"), "movie first")
        left, top, right, bottom = map(int, re.findall(r"\d+", box))
        y = str((top + bottom)//2)
        adb("shell", "input", "swipe", str(right-85), y, str(left+85), y, "300")
        wait_for(lambda: first("继续收听《林间"), "queue first after swipe")
        tap(menu)
        tap("切换到有声书")
        wait_for(lambda: first("继续收听《山居笔记"), "audiobook first")
        assert client.call("/home?extended=true&works=true") == before
        print("PASS category taps and swipe with original positions", flush=True)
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
