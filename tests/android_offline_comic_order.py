"""Download, sync from another device, then read after stopping the service."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit
from zipfile import ZipFile

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from comic_groups import picture
from offline_comic_order import seed
from windows_comic_upgrade import windows_host
from windows_organizer_all import route, change


def exercise(root, args):
    adb = install_emulator_apk(args)

    def visible(label):
        return any(label in (n.get("text"), n.get("content-desc")) for n in controls(adb))

    def tap(label):
        tap_control(adb, "text", label)

    for i in (2, 10):
        path = root / "books" / f"卷{i}" / f"散篇{i}.cbz"
        path.parent.mkdir(parents=True)
        with ZipFile(path, "w") as z:
            for n in range(3):
                z.writestr(f"{n}.png", picture(30+i+n))
    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, files, state = seed(account, guest, code)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("选话，共 2 话"), "personal series")
        tap_control(adb, "content-desc", "下载漫画")
        tap("整套全选")
        tap("下载所选")
        wait_for(lambda: visible("漫画已下载 2 项。"), "two issues on device", 55)
        group = state["groups"][0]["id"]
        state = change(client, route(), state, op="moveIssue", group=group, item=files[0]["id"], position=1)
        state = change(client, route(), state, op="rename", group=group, name="渡口")
        tap("同步进度与笔记")
        wait_for(lambda: visible("渡口"), "updated series name")
        wait_for(lambda: visible("阅读 · 第1话 · 散篇10"), "renumbered first chapter")
        wait_for(lambda: visible("可连读至第2话 · 散篇2"), "next chapter")
        print("PASS downloaded both chapters and synced new name and order", flush=True)
        change(client, route(), state, op="comicFolder", group=group, enabled=False)
        tap("同步进度与笔记")
        wait_for(lambda: visible("散篇10") and not visible("离线选话"), "standalone files")
    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible("散篇2") and visible("散篇10"), "both books after process restart")
    assert not visible("离线选话")
    tap("离线阅读")
    wait_for(lambda: visible("1 / 3 页"), "open cached file")
    print("PASS cancelled collection stays dissolved after server stop and APK restart", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--apk", type=Path, required=True)
    p.add_argument("--serial", required=True)
    p.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
