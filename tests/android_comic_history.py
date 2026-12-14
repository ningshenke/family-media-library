"""Drive the real WebView comic history on a disposable phone emulator."""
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
    prepare(directory, 136)

    def tap(prefix):
        def locate():
            for node in controls(adb):
                if any((node.get(attr) or "").startswith(prefix) for attr in ("text","content-desc")):
                    return node.get("bounds")
        rect = wait_for(locate, prefix)
        x1, y1, x2, y2 = map(int, re.findall(r"\d+", rect))
        adb("shell", "input", "tap", str((x1+x2)//2), str((y1+y2)//2))

    with windows_host(directory, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=90)["failed"]
        group, = client.call("/comic-series")
        path = {c["number"]: "/books/" + c["book"] for c in group["chapters"]}
        for i in (1, 16, 38):
            client.call(path[i]+"/progress", "PUT", dict(page=1, revision=0))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        def near_swipe(number, direction):
            label = f"第{number:03}话"
            def locate():
                return next((n.get("bounds") for n in controls(adb) if n.get("text") == label), None)
            x1, y1, x2, y2 = map(int, re.findall(r"\d+", wait_for(locate, label)))
            x, y = (x1+x2)//2, str((y1+y2)//2)
            adb("shell", "input", "swipe", str(x), y, str(x+direction*(x2-x1)), y, "350")
        near_swipe(38, -1)
        near_swipe(43, 1)
        wait_for(lambda: any(n.get("text") == "第038话" for n in controls(adb)), "nearby group restored")
        assert client.call(path[43])["revision"] == 0
        tap_control(adb, "text", "最近使用")
        tap("分话记录")
        assert all(client.call(path[i])["revision"] == 1 for i in (1, 16, 38))
        tap("继续阅读《云海行舟》 第016话")
        def opened():
            labels = {node.get("text") for node in controls(adb)}
            return "第016话" in labels and "2 / 3" in labels

        wait_for(opened, "selected earlier issue on the saved page")
        saved = client.call(path[16])
        assert saved["page"] == 1 and saved["revision"] == 1
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any("第 16 话" in (n.get("text") or "") and "第 2 / 3 页" in n.get("text")
                             for n in controls(adb)), "changed hero and retained page")
        assert all(client.call(path[i])["revision"] == 1 for i in (1, 38))
        tap("继续阅读《云海行舟》 第038话")
        def resumed():
            labels = {node.get("text") for node in controls(adb)}
            return "第038话" in labels and "2 / 3" in labels
        wait_for(resumed, "inline preview on the saved page")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: any("第 38 话" in (n.get("text") or "") and "第 2 / 3 页" in n.get("text")
                             for n in controls(adb)), "returned to the five nearby issues")
        assert all(client.call(path[i])["revision"] == 1 for i in (1, 16, 38))
        print("PASS WebView nearby swipe, grouped and inline history, both saved pages and Back")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
