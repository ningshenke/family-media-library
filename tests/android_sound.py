"""Browse music and audiobooks with native playback in the signed APK on a disposable portrait emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from music_lists import detail, edit
from windows_sound import prepare, seed
from windows_comic_upgrade import windows_host


def exercise(root, args):
    prepare(root)
    adb = install_emulator_apk(args)

    def bounds(label):
        for n in controls(adb):
            if (n.get("text") or n.get("content-desc") or "").startswith(label):
                x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
                if right > x and bottom > y:
                    return x, y, right, bottom

    def tap(label):
        x, y, right, bottom = wait_for(lambda: bounds(label), label, 16)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def playing(title):
        session = adb("shell", "dumpsys", "media_session")
        return "PLAYING(3)" in session and any(title in line and "description=" in line
                                               for line in session.splitlines())

    def key(name):
        adb("shell", "input", "keyevent", "KEYCODE_"+name)

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        client, _, _, songs = seed(guest, code, account)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds("书房导航"), "signed in")
        tap("收听")
        tap("收藏")
        wait_for(lambda: bounds("1 林间"), "favorite track")
        tap("队列")
        wait_for(lambda: bounds("队列模式") and bounds("2 林间"), "queue mode and tracks")
        tap("专辑")
        tap("继续收听《潮声》")
        wait_for(lambda: playing("潮声"), "native player", 18)
        assert [t["title"] for t in detail(client)["tracks"]] == ["潮声","林间"]
        adb("shell", "cmd", "media_session", "dispatch", "pause")
        wait_for(lambda: bounds("本地封面 · 港湾"), "native cover")
        key("BACK")
        wait_for(lambda: bounds("书房导航"), "back to album tiles")
        tap("打开播放队列")
        wait_for(lambda: bounds("输入曲名或序号"), "mini player opens native queue")
        assert not playing("潮声")
        key("BACK")
        wait_for(lambda: bounds("本地封面 · 港湾"), "return from queue")
        key("BACK")
        wait_for(lambda: bounds("书房导航"), "return to music library")
        tap("打开播放器《港湾》")
        wait_for(lambda: bounds("本地封面 · 港湾"), "same native session")
        assert not playing("潮声")
        assert [t["title"] for t in detail(client)["tracks"]] == ["潮声","林间"]
        adb("shell", "cmd", "media_session", "dispatch", "play")
        wait_for(lambda: playing("潮声"), "resume intact queue")
        print("PASS signed APK favorites, active album control and original paused queue", flush=True)
        key("SLEEP")
        try:
            edit(client, "queue", "next", track=songs["纸船"])
            time.sleep(6)
            adb("shell","cmd","media_session","dispatch","next")
            wait_for(lambda: playing("纸船"), "next track after remote queue edit", 15)
        finally:
            key("WAKEUP")
            adb("shell","wm","dismiss-keyguard")
        print("PASS queue changed during screen-off playback and media transport advanced",flush=True)
        key("BACK")
        wait_for(lambda: bounds("书房导航"), "back to online music")
        tap_control(adb, "text", "歌曲")
        tap("播放《夏日来信序曲》")
        wait_for(lambda: playing("夏日来信序曲"), "native song list")
        assert len(detail(client)["tracks"]) == 10
        adb("shell", "cmd", "media_session", "dispatch", "next")
        wait_for(lambda: playing("夜班列车序曲"), "next song from sorted library")
        key("BACK")
        wait_for(lambda: bounds("书房导航"), "return from library queue")
        print("PASS song list and system next across albums", flush=True)
        tap("有声书")
        wait_for(lambda: bounds("在听") and playing("夜班列车序曲"), "song survives switch to books")
        tap("在听")
        tap("查看章节《山居笔记》")
        wait_for(lambda: bounds("上次收听"), "saved chapter")
        tap("按目录序号选章")
        tap("播放目录第 4 项")
        wait_for(lambda: playing("第004章"), "native audiobook chapter", 18)
        adb("shell", "cmd", "media_session", "dispatch", "pause")
        wait_for(lambda: bounds("播放") and not playing("第004章"), "paused audiobook")
        key("BACK")
        wait_for(lambda: bounds("书房导航"), "return to library")
        tap("打开章节目录")
        wait_for(lambda: bounds("输入章名或序号"), "mini player enters native catalog")
        assert not playing("第004章")
        tap("输入章名或序号")
        adb("shell", "input", "text", "55")
        tap("55　第055章")
        wait_for(lambda: playing("第055章"), "native catalog selection")
        print("PASS paused mini player opens chapter list and plays the 55th item", flush=True)
        key("HOME")
        wait_for(lambda: playing("第055章"), "background audiobook")
        adb("shell", "cmd", "media_session", "dispatch", "pause")
        print("PASS selected audiobook chapter and background native session")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
