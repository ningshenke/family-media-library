"""Exercise offline manual comic membership against a disposable Windows service."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_group_downloads import bounds
from windows_organizer_all import change, route
from android_session import enter_room, install_emulator_apk, tap_control
from offline_issue_moves import PATH, prepare, seed
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 35)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def toggle(title):
        def match():
            for node in controls(adb):
                if title in (node.get("text") or node.get("content-desc") or ""):
                    return list(map(int, re.findall(r"\d+", node.get("bounds"))))

        x, y, right, bottom = wait_for(match, title)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def visible(label):
        return bool(bounds(adb, label))

    def open_roster():
        tap("整理分组")
        tap("漫画合集")

    def edit():
        open_roster()
        toggle("散篇1")
        wait_for(lambda: visible("将移出"), "member removal")
        toggle("散篇5")
        wait_for(lambda: visible("将加入"), "appending downloaded issue")
        tap("核对分话")
        # WebView may expose the whole scrollable review as a single node.
        wait_for(lambda: any("追加 1" in " ".join(n.get("text", "").split())
                             for n in controls(adb)), "review")
        tap("确认保存")
        wait_for(lambda: visible(pending), "local change")

    pending = "分话增删待同步 · 可在整理分组撤销"
    prepare(root)
    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, files, state = seed(account, guest, code)
        port = urlsplit(guest.base).port
        origin = "http://10.0.2.2:" + str(port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("选话，共 4 话"), "personal series")
        tap_control(adb, "content-desc", "下载漫画")
        tap_control(adb, "text", "整套全选")
        tap("下载所选")
        wait_for(lambda: visible("漫画已下载 4 项。"), "four issues on device", 55)
        wait_for(lambda: visible("调整话序"), "manual order")
        change(client, route(), client.call(route()), op="membership", group=state["groups"][0]["id"],
               add=False, files=files[-1:])
        tap("同步进度与笔记")
        wait_for(lambda: visible("散篇5"), "standalone chapter")
        print("PASS standalone chapter ready beside three downloaded issues", flush=True)
    enter_room(adb, origin, offline=True)
    edit()
    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible(pending), "survived process restart")
    open_roster()
    tap("撤销增删")
    tap("确认撤销")
    wait_for(lambda: visible("已撤销本机的合集成员更改。"), "undo")
    assert not visible(pending)
    edit()
    print("PASS service stopped, membership changes, app restart and undo", flush=True)
    with windows_host(root, args.host, port=port) as (guest, _):
        client.base = guest.base

        def matched():
            request = dict(owner=state["owner"], items=files)
            rows = client.call(PATH+"?sequence=1", "POST", request)["items"]
            return rows[2]["hidden"] and [r.get("sequence", {}).get("number") for r in rows] == [None, 1, 2, 3, 4]

        tap_control(adb, "text", "同步进度与笔记")
        wait_for(matched, "server issue positions", 45)
        wait_for(lambda: visible("调整话序") and not visible(pending), "confirmed order")
        print("PASS membership, numbering and hidden flag confirmed after reconnection", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--apk", type=Path, required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
