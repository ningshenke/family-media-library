"""Resume only tagged songs after terminating a disposable emulator's signed app."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile

from android_comic_release import controls, sign_in, wait_for
from android_download_budget import gate
from android_group_downloads import bounds
from android_session import enter_room, install_emulator_apk
from audio_uploads import sample
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 15)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    folder = root / "music/港湾"
    folder.mkdir(parents=True)
    titles = ["01清风", "02细雨", "03归途"]
    for i, title in enumerate(titles):
        (folder / (title + ".wav")).write_bytes(sample(184+i))

    with windows_host(root, args.host, setup=True) as (guest, code), gate(guest.base) as relay:
        origin, requested, release, ranges = relay
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        client.call("/music/scan", "POST")
        data = client.call(ROUTE)
        songs = [dict(kind="music", id=row["id"]) for row in data["files"] if row["title"] in titles[::2]]
        assert len(songs) == 2
        change(client, ROUTE, data, op="create", category="tag", name="Mix", files=songs)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds(adb, "我的书架"), "sign in")
        enter_room(adb, origin, offline=True)
        tap("离线影音")
        tap("查找可下载内容")
        adb("shell", "input", "swipe", "530", "1780", "530", "620", "400")
        for title in titles:
            tap(title)
        tap("下载所选")
        assert requested.wait(25), ranges
        adb("shell", "am", "force-stop", "dev.readerrs.app")
        release.set()
        print("PASS interrupted first song at 2 MiB")
        enter_room(adb, origin, offline=True)
        wait_for(lambda: bounds(adb, "下载任务 · 3"), "restored tasks")
        # Some WebViews omit the accessible name for an empty search box.
        # Locate the visible input between the task heading and the filters.
        def search_box():
            nodes = controls(adb)

            def rect(node):
                return tuple(map(int, re.findall(r"\d+", node.get("bounds"))))

            header = next((rect(n) for n in nodes if "下载任务 · 3" in n.get("text", "")), None)
            filters = next((rect(n) for n in nodes if "按任务状态筛选" in n.get("text", "")), None)
            if header and filters:
                boxes = [rect(n) for n in nodes if n.get("class") == "android.widget.EditText"]
                return next((b for b in boxes if header[1] < b[1] < b[3] <= filters[1]), None)

        x, y, right, bottom = wait_for(search_box, "task search input")
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))
        adb("shell", "input", "text", "mix")
        if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("继续匹配的 2 项影音")
        wait_for(lambda: bounds(adb, "没有匹配的单项下载"), "completed tag")
        wait_for(lambda: bounds(adb, "下载任务 · 1"), "unmatched task")
        assert ranges == ["bytes=0-2097151", "bytes=2097152-2944043", "bytes=2097152-2944043",
                          "bytes=0-2097151", "bytes=2097152-2976043"], ranges
        print("PASS filtered restart, exact saved range and untouched untagged song")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
