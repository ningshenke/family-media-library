"""Check the signed APK with a stale selection and a cold queue restart."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from offline_queue_review import prepare, seed
from windows_comic_upgrade import windows_host
from windows_organizer_all import change, route


def exercise(root, args):
    adb = install_emulator_apk(args)

    def visible(label):
        return any(label in (n.get("text") or n.get("content-desc") or "") for n in controls(adb))

    def tap(label):
        tap_control(adb, "text", label)

    prepare(root, 3)
    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, group = seed(login, guest, code)
        chapters = client.call("/comic-series")[0]["chapters"]
        first = [dict(kind="books", id=chapters[0]["book"])]
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, login)
        wait_for(lambda: visible("选话，共 3 话"), "personal series")
        tap_control(adb, "content-desc", "下载漫画")
        tap("整套全选")
        wait_for(lambda: visible("已选 3 项"), "download selection")
        # Change the same account from another client after the dialog opened.
        state = change(client, route(), client.call(route()), op="hide", hidden=True, files=first)
        state = change(client, route(), state, op="moveIssue", group=group, item=chapters[2]["book"], position=1)
        tap("下载所选")
        wait_for(lambda: visible("1 项已隐藏"), "held issue", 50)
        assert visible("已完成 2 / 3") and not visible("散篇1")
        print("PASS stale APK picker held hidden file and finished two visible entries", flush=True)
        change(client, route(), state, op="hide", hidden=False, files=first)
        enter_room(adb, origin, offline=True)
        tap("继续下载")
        # A reconnect sync may replace the transient completion notice.
        # Check the durable shelf and the absence of a pending queue.
        wait_for(lambda: visible("已下载 3 / 3 话") and not visible("继续下载"), "restored last file", 50)
        print("PASS restart and finish only the restored issue", flush=True)
    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible("已下载 3 / 3 话"), "complete offline series")
    assert visible("阅读 · 第1话 · 散篇3") and visible("可连读至第3话 · 散篇2")
    print("PASS offline current order after stopping the service", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--apk", type=Path, required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
