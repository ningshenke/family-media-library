"""Open a distant issue from the mixed Home summary on an emulator."""
import argparse
from pathlib import Path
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

    def visible(name):
        return any(n.get("text") == name for n in controls(adb))

    (directory/"books"/"新书.txt").write_text("第一章\n山间夜雨。" * 30, encoding="utf8")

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
        wait_for(lambda: visible("选话，共 136 话"), "Home summary")
        tap_control(adb, "text", "选话，共 136 话")
        wait_for(lambda: visible("分话预览"), "complete directory")
        for _ in range(4):
            tap_control(adb, "text", "下一个话数区间")
        wait_for(lambda: visible("121–136"), "last group")
        entry = wait_for(lambda: next((n.get("text") for n in controls(adb)
                                      if "第121话" in n.get("text", "")), None), "issue 121")
        tap_control(adb, "text", entry)
        wait_for(lambda: client.call(path[121])["revision"] > 0, "read distant issue")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: visible("选话，共 136 话") and
                 any("121" in n.get("text", "") for n in controls(adb)), "resume on Home")
        assert client.call(path[38])["page"] == 1 and client.call(path[38])["revision"] == 1
        print("PASS installed APK, long-series directory, open issue 121, Back and resume")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
