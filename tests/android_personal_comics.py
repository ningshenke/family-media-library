"""Personal comic folders, selection and system Back on an Android emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from notebook import Client
from personal_comics import setup
from windows_comic_upgrade import windows_host
from windows_organizer_all import route, change


def exercise(root, args):
    adb = install_emulator_apk(args)
    setup(root)

    def find(name):
        return next((n.get("bounds") for n in controls(adb)
                     if name in (n.get("text"), n.get("content-desc"))), None)

    def tap(name):
        x, y, right, bottom = map(int, re.findall(r"\d+", wait_for(lambda: find(name), name)))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=80)["failed"]
        data = client.call(route())
        ids = {f["title"]: f["id"] for f in data["files"]}
        files = [dict(kind="books", id=ids[title]) for title in ("散篇10", "散篇2")]
        change(client, route(), data, op="create", category="folder", name="江湖", files=files)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        for title in ("我的", "我的文件", "虚拟文件夹", "江湖 2 项", "设为漫画合集", "确认归组"):
            tap(title)

        def series():
            return [g for g in client.call("/comic-series") if g["folder"].endswith("/江湖")]

        wait_for(series, "Android grouping visible on server")
        assert [c["book"] for c in series()[0]["chapters"]] == [ids["散篇2"], ids["散篇10"]]
        print("PASS Android personal series across two directories", flush=True)
        tap("散篇10，第 2 话，调整话序")
        wait_for(lambda: find("移动"), "reorder dialog")
        adb("shell", "input", "keyevent", "KEYCODE_MOVE_END")
        adb("shell", "input", "keyevent", "KEYCODE_DEL")
        adb("shell", "input", "text", "1")
        tap("移动")
        wait_for(lambda: series()[0]["chapters"][0]["book"] == ids["散篇10"], "move on server")
        tap("打开 散篇10")
        wait_for(lambda: find("切到下一话") or find("下一话"), "reader issue navigation")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("取消漫画合集")
        tap("取消归组")
        wait_for(lambda: not series(), "ungroup")
        folder, = client.call(route())["groups"]
        assert "issues" not in folder
        members = client.call(route(space="folder", group=folder["id"]))["files"]
        assert {f["id"] for f in members} == {ids["散篇2"], ids["散篇10"]}
        print("PASS reorder, open, Android Back, restore automatic groups and retain folder", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--apk", type=Path, required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
