"""Download a personal folder, with a signed APK and a disposable portrait emulator only."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from audio_uploads import sample
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def bounds(adb, label):
    for n in controls(adb):
        if any(" ".join((n.get(k) or "").split()).startswith(label) for k in ("text", "content-desc")):
            x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
            if right > x and bottom > y:
                return x, y, right, bottom


def exercise(root, args):
    adb = install_emulator_apk(args)
    for i, title in enumerate(["01清风", "02细雨", "03归途", "04月色"]):
        folder = root / ("music/专辑"+str(i+1))
        folder.mkdir(parents=True)
        (folder / (title+".wav")).write_bytes(sample(71+i))

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 12)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def playing(title):
        session = adb("shell", "dumpsys", "media_session")
        return "PLAYING(3)" in session and any(title in line and "description=" in line
                                               for line in session.splitlines())

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        admin.call("/music/scan", "POST")
        data = admin.call(ROUTE)
        songs = [dict(id=i["id"], kind="music") for i in data["files"] if "细雨" not in i["title"]]
        assert len(songs) == 3
        change(admin, ROUTE, data, op="create", category="folder", name="出门", files=songs)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds(adb, "我的书架"), "signed in")
        for label in ("我的", "我的文件", "虚拟文件夹", "出门", "下载本组"):
            tap(label)
        wait_for(lambda: bounds(adb, "待下载 3 项"), "complete preview")
        # Unplug two synthetic originals after preview. The third must still
        # finish. Restore the same bytes and explicitly retry only one first.
        offline = [root / "music/专辑1/01清风.wav", root / "music/专辑3/03归途.wav"]
        for f in offline:
            f.rename(root / f.name)
        tap("开始下载")
        wait_for(lambda: bounds(adb, "重试未完成项"), "two unavailable songs", 30)
        for f in offline:
            (root / f.name).rename(f)
        tap("管理本批")
        wait_for(lambda: bounds(adb, "已完成 1 项"), "one finished")
        tap("重试此项")
        wait_for(lambda: bounds(adb, "2 / 3"), "only the selected song completed")
        tap("重试未完成项")
        wait_for(lambda: bounds(adb, "分组下载完成"), "group finished", 25)
        wait_for(lambda: bounds(adb, "本机分组"), "local folder")
    # Stop the host and launch the installed copy from a cold start.
    enter_room(adb, origin, offline=True)
    tap("按标签或虚拟文件夹浏览下载")
    tap("出门")
    tap("分组连播")
    tap("从第 1 项开始")
    wait_for(lambda: playing("清风"), "first album")
    adb("shell", "cmd", "media_session", "dispatch", "pause")
    print("PASS signed Android APK, personal folder batch, individual retry, cold offline start and native music playback")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
