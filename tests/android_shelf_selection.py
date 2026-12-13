"""Check the signed WebView client on a disposable Android emulator."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_shelf_selection import prepare, shelved


def exercise(directory, args):
    adb = install_emulator_apk(args)
    prepare(directory, count=8)

    def tap(text):
        tap_control(adb, "text", text)

    with windows_host(directory, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        assert not client.call("/books/scan", "POST")["failed"]
        group, = client.call("/comic-series")
        issue = {c["number"]: c["book"] for c in group["chapters"]}
        client.call("/books/"+issue[4]+"/progress", "PUT", dict(page=1, revision=0))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        tap("挑选分话")
        tap("第003话")
        tap("第006话")
        tap("加入书架")
        wait_for(lambda: shelved(client) == {issue[3],issue[6]}, "selected issues")
        tap("选书入架")
        tap("全选结果")
        tap("取消")
        wait_for(lambda: any(n.get("text") == "我的书架" for n in controls(adb)), "return to shelf")
        assert shelved(client) == {issue[3],issue[6]}
        print("PASS signed client issue selection and cancellation on Android")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
