"""Exercise offline manual comic moves against a disposable Windows service."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_edit_reading_list import stable_buttons
from android_session import enter_room, install_emulator_apk, tap_control
from offline_issue_moves import PATH, prepare, seed
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)
    tap = stable_buttons(adb)

    def visible(label):
        return any(label in (n.get("text"), n.get("content-desc")) for n in controls(adb))

    def current():
        for n in controls(adb):
            match = re.fullmatch(r"当前第 (\d+) 话", n.get("text", ""))
            if match:
                return int(match.group(1))

    def adjust():
        tap("调整话序")
        start = wait_for(current, "current issue")
        assert start in (1, 2, 4, 5)
        end = 4 if start < 3 else 2
        for _ in range(abs(start-end)):
            tap("后移" if start < end else "前移")
        wait_for(lambda: visible(f"第 {start} 话 → 第 {end} 话"), "affected region")
        tap("保存话序")
        wait_for(lambda: visible(pending), "local change")
        return start, end

    pending = "话序已保存在本机 · 可撤销"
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
        print("PASS downloaded four visible issues from a five-issue series", flush=True)
    enter_room(adb, origin, offline=True)
    adjust()
    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible(pending), "survived process restart")
    tap("调整话序")
    tap("撤销上次")
    wait_for(lambda: visible("已撤销上次调序。"), "undo")
    assert not visible(pending)
    start, end = adjust()
    expected = list(files)
    expected.insert(end-1, expected.pop(start-1))
    positions = [expected.index(f)+1 for f in files]
    print("PASS launch with service down, move across hidden slot, restart and undo", flush=True)
    with windows_host(root, args.host, port=port) as (guest, _):
        client.base = guest.base

        def matched():
            request = dict(owner=state["owner"], items=files)
            rows = client.call(PATH+"?sequence=1", "POST", request)["items"]
            return rows[2]["hidden"] and [r["sequence"]["number"] for r in rows] == positions

        tap_control(adb, "text", "同步进度与笔记")
        wait_for(matched, "server issue positions", 45)
        wait_for(lambda: visible("调整话序") and not visible(pending), "confirmed order")
        print("PASS all five positions and hidden flag confirmed after reconnection", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--apk", type=Path, required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
