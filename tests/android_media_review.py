"""Verify a signed Android build with the local host and a disposable emulator."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_offline_groups import bounds
from android_session import enter_room, install_emulator_apk
from audio_uploads import sample
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    adb = install_emulator_apk(args)
    folder = root / "music/港湾"
    folder.mkdir(parents=True)
    for i, title in enumerate(["01清风", "02细雨", "03归途"]):
        (folder / (title+".wav")).write_bytes(sample(60+i))

    def visible(label):
        return any(label in (n.get("text") or n.get("content-desc") or "") for n in controls(adb))

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(adb, label), label, 15)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        admin.call("/music/scan", "POST")
        data = admin.call(ROUTE)
        songs = [dict(id=i["id"], kind="music") for i in data["files"] if "细雨" not in i["title"]]
        assert len(songs) == 2
        state = change(admin, ROUTE, data, op="create", category="tag", name="出门", files=songs)
        group = state["groups"][0]["id"]
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: visible("我的书架"), "signed in")
        enter_room(adb, origin, offline=True)
        tap("离线影音")
        tap("查找可下载内容")
        adb("shell", "input", "swipe", "530", "1780", "530", "620", "400")
        for title in ["01清风", "02细雨", "03归途"]:
            tap(title)
        state = change(admin, ROUTE, state, op="hideTag", group=group, hidden=True)
        tap("下载所选")
        wait_for(lambda: visible("2 项已隐藏"), "hidden songs held", 45)
        assert visible("1 项下载") and visible("02细雨") and not visible("01清风")
        print("PASS stale music selection, two held and one downloaded", flush=True)
        tap("空间管理")
        wait_for(lambda: visible("移除所选"), "space dialog in media view")
        assert visible("按类别查看占用") and visible("未完成")
        tap("关闭")
        wait_for(lambda: visible("同步影音进度") and visible("02细雨"), "return to media without navigation")
        assert not visible("01清风") and not visible("03归途")
        print("PASS on-device space manager returns to the filtered media list", flush=True)
        enter_room(adb, origin, offline=True)
        wait_for(lambda: visible("本机分组"), "hidden tasks after restart")
        assert not visible("01清风")
        change(admin, ROUTE, state, op="hideTag", group=group, hidden=False)
        enter_room(adb, origin, offline=True)
        tap("离线影音")
        tap("继续全部未完成下载")
        wait_for(lambda: visible("所选影音已下载"), "finish two held songs", 45)
        print("PASS restart, restore tag and complete pending downloads", flush=True)
    enter_room(adb, origin, offline=True)
    wait_for(lambda: visible("本机分组"), "cold offline group")
    tap("按标签或虚拟文件夹浏览下载")
    tap("出门")
    tap("曲目")
    wait_for(lambda: visible("01清风") and visible("03归途"), "restored offline songs")
    assert not visible("02细雨")
    print("PASS restored tracks in offline tag after service stop", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
