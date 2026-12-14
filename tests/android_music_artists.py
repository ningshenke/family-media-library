"""Exercise artist playback and Android Media3 on a dedicated API emulator."""
import argparse
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from music_lists import detail
from windows_music_artists import prepare, seed
from windows_comic_upgrade import windows_host


def exercise(root, args):
    prepare(root, args.ffmpeg)
    adb = install_emulator_apk(args)

    def bounds(prefix):
        for node in controls(adb):
            if (node.get("text") or node.get("content-desc") or "").startswith(prefix):
                x, y, r, b = map(int, re.findall(r"\d+", node.get("bounds")))
                if r > x and b > y:
                    return x, y, r, b

    def tap(prefix):
        x, y, r, b = wait_for(lambda: bounds(prefix), prefix, 16)
        adb("shell", "input", "tap", str((x+r)//2), str((y+b)//2))

    def screenshot(name):
        if args.screens:
            image = subprocess.check_output(
                [args.adb, "-s", args.serial, "exec-out", "screencap", "-p"], timeout=20)
            (args.screens/name).write_bytes(image)

    def playing(title):
        session = adb("shell", "dumpsys", "media_session")
        return "PLAYING(3)" in session and any(
            title in line and "description=" in line for line in session.splitlines())

    def key(name):
        adb("shell", "input", "keyevent", "KEYCODE_"+name)

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client = seed(guest, code, account)
        enter_room(adb, "http://10.0.2.2:"+str(urlsplit(guest.base).port))
        sign_in(adb, account)
        wait_for(lambda: bounds("我的书架"), "signed in")
        tap("音乐")
        tap("艺人")
        tap("查看艺人「林川」")
        wait_for(lambda: bounds("全部播放"), "artist sheet")
        screenshot("androidSongs.png")
        assert not detail(client)["tracks"]
        tap("全部播放")
        wait_for(lambda: playing("晚风"), "native queue", 18)
        items = detail(client)["tracks"]
        assert len(items) == 5 and all(t["artist"] == "林川" for t in items), items
        assert [t["title"] for t in items[:2]] == ["晚风","向海"]
        print("PASS selected performer, all eligible tracks across physical albums",flush=True)
        key("SLEEP")
        try:
            wait_for(lambda: playing("晚风"), "screen off")
            adb("shell","cmd","media_session","dispatch","next")
            wait_for(lambda: playing("向海"), "next in screen-off artist queue", 15)
            adb("shell","cmd","media_session","dispatch","pause")
        finally:
            key("WAKEUP")
            adb("shell","wm","dismiss-keyguard")
        key("BACK")
        wait_for(lambda: bounds("打开播放器 · 向海 · 队列 2/5"), "correct mini player")
        screenshot("androidArtist.png")
        tap("停止播放")
        wait_for(lambda: not bounds("迷你播放器"), "player closed")
        print("PASS screen-off Media3 next, pause, return to artist view, mini queue position and stop")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--screens", type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
