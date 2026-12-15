"""Open a multi-row personal shelf on a disposable Android emulator."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_personal_shelf import prepare, seed


def exercise(root, args):
    adb = install_emulator_apk(args)
    prepare(root)

    def shown(label):
        return any(n.get("text") == label for n in controls(adb))

    def tap(label):
        tap_control(adb, "text", label)

    def back():
        adb("shell", "input", "keyevent", "KEYCODE_BACK")

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, books = seed(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap("筛选与排序")
        tap("切换到列表")
        wait_for(lambda: not shown("分组"), "closed preview controls")
        tap("筛选与排序")
        tap("切换到封面")
        tap("查看完整书架")
        wait_for(lambda: shown("返回首页") and shown("24 部"), "open shelf from the heading")
        back()
        wait_for(lambda: shown("打开我的书架"), "home after heading")
        tap("打开我的书架")
        wait_for(lambda: shown("返回首页"), "shelf navigation")
        assert "mInputShown=true" not in adb("shell", "dumpsys", "input_method")
        tap("在读")
        wait_for(lambda: shown("旅途手记 23"), "only reading title")
        tap("家庭书库")
        wait_for(lambda: shown("25 部") and shown("整理书库"), "full family collection")
        assert "mInputShown=true" not in adb("shell", "dumpsys", "input_method")
        tap("筛选书库")
        wait_for(lambda: shown("未入架"), "library dialog")
        tap("未入架")
        wait_for(lambda: shown("查看 1 部作品"), "filtered count")
        back()
        wait_for(lambda: shown("25 部") and not shown("未入架"), "discard draft")
        tap("筛选书库")
        tap("未入架")
        tap("查看 1 部作品")
        wait_for(lambda: shown("待入架") and shown("1 部"), "only unshelved title")
        tap("取消筛选，未入架")
        wait_for(lambda: shown("25 部"), "reset membership")
        tap("筛选书库")
        tap("文字")
        tap("已在架")
        tap("查看 24 部作品")
        wait_for(lambda: shown("24 部"), "multiple conditions")
        tap("清除 2 项筛选")
        wait_for(lambda: shown("25 部"), "reset all library filters")
        tap("我的书架")
        wait_for(lambda: shown("1 部") and shown("旅途手记 23"), "retained personal filter")
        path = books["旅途手记 23"]
        saved = client.call(path)
        tap_control(adb, "text", "旅途手记 23", long_press=True, button=True)
        wait_for(lambda: shown("关闭作品详情") and shown("旅途手记 23"), "long press on title")
        back()
        wait_for(lambda: shown("1 部") and not shown("关闭作品详情"), "return from details")
        assert client.call(path)["revision"] == saved["revision"]
        position = wait_for(lambda: next((n.get("text") for n in controls(adb)
                                          if n.get("class") == "android.widget.Button" and
                                          n.get("text", "").startswith("继续阅读《旅途手记 23》")), None),
                            "resume on shelf")
        assert "第 1 /" in position and "<1%" in position
        tap_control(adb, "text", position, button=True)
        wait_for(lambda: any("河畔传来" in n.get("text", "") for n in controls(adb)), "novel")
        back()
        wait_for(lambda: shown("返回首页") and shown("1 部"), "filtered shelf after reading")
        tap("筛选与排序")
        wait_for(lambda: shown("分组"), "shelf menu")
        back()
        wait_for(lambda: shown("返回首页") and not shown("分组"), "only menu dismissed")
        back()
        wait_for(lambda: shown("打开我的书架") and shown("继续阅读"), "home after Back")
        tap("打开我的书架")
        wait_for(lambda: shown("24 部"), "cleared filters")
        tap("选书入架")
        wait_for(lambda: shown("取消"), "picker")
        back()
        wait_for(lambda: shown("返回首页") and shown("24 部"), "picker back to shelf")
        tap("家庭书库")
        wait_for(lambda: shown("25 部"), "family collection before back")
        back()
        wait_for(lambda: shown("打开我的书架") and shown("继续阅读"), "family to home")
        assert client.call(books["旅途手记 23"])["offset"] == 10
        print("PASS Android shelf entry, keyboard, reader, filters, picker and system Back")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
