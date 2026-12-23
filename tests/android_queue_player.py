"""Check edits from the signed native player against a disposable Windows server."""
import argparse
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from music_lists import edit, detail
from windows_sound import add_lyrics, prepare, seed
from windows_comic_upgrade import windows_host
from windows_embedded_art import artwork


def exercise(root, args):
    prepare(root)
    add_lyrics(root)
    (root/'music/港湾/cover.png').write_bytes(artwork(0))
    adb = install_emulator_apk(args)

    def tap(label, play_title=None):
        def find():
            for n in controls(adb):
                # The home card includes the album and elapsed time in its accessible name.
                if label in (n.get("text"), n.get("content-desc")) or (
                        label.startswith("继续收听《") and (n.get("text") or "").startswith(label+" ")):
                    x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
                    if right > x and bottom > y:
                        return str((x+right)//2), str((y+bottom)//2)
        point = wait_for(find, label)
        if play_title:
            # Resolve the button first. A moving seek bar keeps UIAutomator
            # from reaching idle, even while the action sheet stays still.
            start = position()
            adb("shell", "cmd", "media_session", "dispatch", "play")
            wait_for(lambda: active(play_title) and position()>start+250, "playing before edit")
        adb("shell", "input", "tap", *point)

    def session():
        return adb("shell", "dumpsys", "media_session")

    def active(title, paused=False):
        s = session()
        return ("PAUSED(2)" if paused else "PLAYING(3)") in s and any(
            title in line and "description=" in line for line in s.splitlines())

    def position():
        return int(re.search(r"state=(?:PLAYING|PAUSED)\(\d+\), position=(\d+)", session())[1])

    def choose(title, op, play_title=None):
        tap("管理曲目 · "+title)
        tap(op, play_title)

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        user, _, _, songs = seed(guest, code, account)
        edit(user, "queue", "add", track=songs["纸船"])

        def order(titles, name="queue"):
            wait_for(lambda: [t["title"] for t in detail(user, name)["tracks"]] == titles, str(titles))

        enter_room(adb, "http://10.0.2.2:"+str(urlsplit(guest.base).port))
        sign_in(adb, account)
        tap("继续收听《潮声》")
        wait_for(lambda: active("潮声"), "playing")
        adb("shell", "cmd", "media_session", "dispatch", "pause")
        wait_for(lambda: active("潮声", True), "initial pause")
        before = position()
        tap("收藏当前歌曲")
        order(["林间", "潮声"], "favorites")
        wait_for(lambda: any(n.get("text")=="取消收藏当前歌曲" for n in controls(adb)), "heart filled")
        if args.screens:
            (args.screens/"nativePlayer.png").write_bytes(subprocess.check_output(
                [args.adb,"-s",args.serial,"exec-out","screencap","-p"],timeout=20))
        playlist = user.call("/music/lists","POST",dict(name="收藏夹二"))
        tap("加入歌单")
        tap("收藏夹二 · 0 首")
        order(["潮声"],playlist["id"])
        tap("加入歌单")
        wait_for(lambda: any(n.get("text")=="收藏夹二 · 已加入" for n in controls(adb)), "playlist membership")
        if args.screens:
            (args.screens/"nativeSongs.png").write_bytes(subprocess.check_output(
                [args.adb,"-s",args.serial,"exec-out","screencap","-p"],timeout=20))
        tap("新歌单名")
        adb("shell","input","text","Evening")
        tap("新建并加入")
        created = wait_for(lambda: next((p for p in user.call("/music/lists")["lists"]
                                         if p["name"]=="Evening"),None),"new playlist")
        order(["潮声"],created["id"])
        assert active("潮声",True) and abs(position()-before)<500
        print("PASS native existing and new playlist for paused track",flush=True)
        tap("取消收藏当前歌曲")
        order(["林间"], "favorites")
        assert active("潮声", True) and abs(position()-before)<500
        print("PASS now-playing favorite and unfavorite on the same paused native track",flush=True)
        tap("选曲")
        before = position()
        choose("纸船", "下一首播放", "潮声")
        order(["潮声", "纸船", "林间"])
        assert active("潮声") and position()>before>6500
        adb("shell", "cmd", "media_session", "dispatch", "pause")
        wait_for(lambda: active("潮声", True), "pause")
        before = position()
        choose("潮声", "收藏歌曲")
        order(["林间", "潮声"], "favorites")
        choose("潮声", "下移")
        order(["纸船", "潮声", "林间"])
        choose("潮声", "上移")
        order(["潮声", "纸船", "林间"])
        assert active("潮声", True) and abs(position()-before)<600
        print("PASS native queue next, favorite and live reordering with playing and paused position", flush=True)
        choose("潮声", "移出队列")
        order(["纸船", "林间"])
        wait_for(lambda: active("纸船", True), "paused successor")
        assert position()<500
        tap("关闭")
        wait_for(lambda: any(n.get("text")=="收藏当前歌曲" for n in controls(adb)), "new track heart")
        tap("选曲")
        choose("纸船", "移出队列", "纸船")
        wait_for(lambda: active("林间"), "playing successor")
        order(["林间"])
        adb("shell", "cmd", "media_session", "dispatch", "pause")
        wait_for(lambda: active("林间", True), "last pause")
        choose("林间", "移出队列并停止播放")
        order([])
        wait_for(lambda: any(n.get("text")=="音乐" for n in controls(adb)), "return from empty queue")
        assert not active("林间")
        order(["林间", "潮声"], "favorites")
        print("PASS paused and playing removal, stop on last song, retained favorites")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--screens", type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
