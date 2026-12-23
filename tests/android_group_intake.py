"""Touch the online group picker and move its results using a signed emulator APK."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_edit_reading_list import stable_buttons
from android_session import enter_room, install_emulator_apk
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import change, route
from windows_organizer_pages import fixture


def exercise(root, args):
    adb = install_emulator_apk(args)
    tap = stable_buttons(adb)

    def point(prefix, widget):
        def find():
            # WebView can name the scroll container after its first child.
            # Only tap the actual toggle, folder button or checkbox.
            return next((n.get("bounds") for n in controls(adb)
                         if n.get("class") == "android.widget."+widget
                         and (n.get("text") or n.get("content-desc") or "").startswith(prefix)
                         and n.get("enabled") == "true" and n.get("bounds") != "[0,0][0,0]"), None)

        x, y, right, bottom = map(int, re.findall(r"\d+", wait_for(find, prefix, 45)))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", dict(name="other", password=secrets.token_hex(12)))
    books = fixture(root, 105)
    with windows_host(root, args.host) as (guest, _):
        client.base = guest.base
        state = client.call(route())
        for name in ("周末", "旅行"):
            state = change(client, route(), state, op="create", category="folder", name=name)
        groups = {g["name"]: g["id"] for g in state["groups"]}

        def members(name):
            return [f["id"] for f in client.call(route(space="folder", group=groups[name]))["files"]]

        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, login)
        tap("我的")
        tap("我的文件")
        point("虚拟文件夹", "ToggleButton")
        point("周末", "Button")
        tap("添加文件")
        point("合成藏书 000000", "CheckBox")
        tap("下一页")
        point("合成藏书 000048", "CheckBox")
        tap("核对 2 项")
        tap("返回继续选择")
        tap("核对 2 项")
        tap("确认添加 2 项")
        expected = [books[i][0] for i in (0, 48)]
        wait_for(lambda: members("周末") == expected, "selected files")
        tap("选中本页")
        tap("移到文件夹")
        if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
        point("旅行", "ToggleButton")
        tap("确认移动")
        wait_for(lambda: members("旅行") == expected and not members("周末"), "moved by ID")
        print("PASS Android group-first paging, review, return, submit and move both IDs")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
