"""Play and switch episodes in the signed APK on a disposable portrait emulator."""
import argparse
import io
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
import time
from urllib.parse import urlsplit
from xml.etree import ElementTree

from PIL import Image

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from windows_cinema import prepare, seed
from windows_comic_upgrade import windows_host


def exercise(root, args):
    prepare(root, args.ffmpeg, transcode=args.transcode)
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

    def back():
        adb("shell", "input", "keyevent", "KEYCODE_BACK")

    def pause():
        # One UIAutomator snapshot can take as long as the idle timer. Locate
        # both targets first, then wake the controls and press pause immediately.
        area = wait_for(lambda: bounds("视频播放器"), "playing surface")
        button = wait_for(lambda: bounds("暂停"), "running player")
        time.sleep(3.3)
        x, y, right, bottom = area
        adb("shell", "input", "tap", str(x+(right-x)//8), str(y+(bottom-y)//5))
        time.sleep(.45)
        x, y, right, bottom = button
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))
        wait_for(lambda: any(n.get("text")=="播放" for n in controls(adb)), "paused controls")

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        admin, paths = seed(guest, code, account)

        if args.transcode:
            for path in paths[:2]:
                assert admin.call(path+"/play", "POST")["mode"] == "video-transcode"

        def progress(i):
            items = admin.call("/videos?id="+paths[i].split("/")[-1])
            return items[0]["progress"]["positionMs"]

        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds("我的书架"), "signed in")
        tap("继续观看《")
        wait_for(lambda: progress(0) > 7500, "resume from seven seconds")
        pause()
        time.sleep(.55)
        first = progress(0)
        assert 7500 < first < 37000, first
        tap("前进 10 秒")
        time.sleep(.65)
        assert abs(progress(0)-first-10000) < 400, (first, progress(0))
        wait_for(lambda: bounds("本季 2 集"), "current season strip")
        assert not bounds("使用兼容播放") and not bounds("自动连播")
        tap("字幕与音轨")
        wait_for(lambda: bounds("关闭面板"), "portrait track sheet")
        back()
        tap("全部选集")
        wait_for(lambda: bounds("自动连播"), "full episode picker")
        back()
        wait_for(lambda: bounds("全部选集"), "return to portrait strip")
        assert abs(progress(0)-first-10000) < 400
        print("PASS portrait track and season sheets, Back and preserved position", flush=True)
        tap("全屏")
        # The emulator can display the immersive tutorial after fullscreen
        # has already appeared. Check both system packages on each poll.
        def fullscreen():
            xml = adb("exec-out", "uiautomator", "dump", "/dev/tty")
            start, end = xml.find("<hierarchy"), xml.rfind("</hierarchy>")
            if start < 0 or end < 0:
                return False
            nodes = list(ElementTree.fromstring(xml[start:end+len("</hierarchy>")]).iter("node"))
            for package in ("android", "com.android.systemui"):
                system = [n for n in nodes if n.get("package") == package]
                if any(n.get("resource-id") == "android:id/immersive_cling_title" or
                       n.get("text") == "Viewing full screen" for n in system):
                    for n in system:
                        if n.get("resource-id") == "android:id/ok" or n.get("text") == "Got it":
                            x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
                            adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))
                            break
                    return False
            return any(n.get("package") == "dev.readerrs.app" and
                       "退出全屏" in (n.get("text"), n.get("content-desc")) for n in nodes)

        wait_for(fullscreen, "full screen")
        rotation = adb("shell", "wm", "user-rotation").split()
        try:
            adb("shell", "wm", "user-rotation", "lock", "1")

            def timeline():
                for node in controls(adb):
                    if node.get("class") == "android.widget.SeekBar" and "播放进度" in node.get("text", ""):
                        rect = tuple(map(int, re.findall(r"\d+", node.get("bounds"))))
                        if rect[2] - rect[0] > rect[3]:
                            return rect

            x, y, right, bottom = wait_for(timeline, "landscape progress slider")
            original = progress(0)
            tap("锁定触控")
            wait_for(lambda: bounds("解锁触控"), "locked player")
            assert not timeline()
            adb("shell", "input", "swipe", str(x + 90), str(y // 2), str(right - 90), str(y // 2), "360")
            back()
            wait_for(timeline, "Back unlocks without leaving the movie")
            assert progress(0) == original
            print("PASS locked swipe, Back to unlock and unchanged progress", flush=True)

            def pointer(kind, ratio, lift=0):
                adb("shell", "input", "motionevent", kind,
                    str(round(x + (right - x) * ratio)), str((y + bottom) // 2 - lift))

            def two_frames():
                # Synthetic sun appears on the right of the paused picture
                # and in the thumbnail at the first quarter of the timeline.
                data = subprocess.check_output([args.adb, "-s", args.serial, "exec-out",
                                                "screencap", "-p"], timeout=10)
                with Image.open(io.BytesIO(data)) as shot:
                    image = shot.convert("RGB").resize((320, 160))

                def sun(left):
                    colors = image.crop((left, 0, left + 160, 160)).getcolors(160 * 160)
                    return sum(n for n, (r, g, b) in colors if r > 220 and g > 190 and b < 197) > 12

                return sun(0) and sun(160)

            pointer("DOWN", .5)
            try:
                pointer("MOVE", .25)
                wait_for(two_frames, "decoded preview alongside main frame", 8)
                assert progress(0) == original
            finally:
                pointer("UP", .25)
            wait_for(lambda: abs(progress(0) - 12000) < 600, "released seek")
            landed = progress(0)
            print("PASS landscape preview and release saved at", landed, flush=True)
            lift = (y + bottom) // 4
            pointer("DOWN", .5)
            try:
                pointer("MOVE", .5, lift)
                pointer("MOVE", .75, lift)
                time.sleep(.45)
                assert progress(0) == landed
            finally:
                pointer("UP", .75, lift)
            wait_for(lambda: abs(progress(0) - 26400) < 400, "precise 2.4 second nudge")
            landed = progress(0)
            print("PASS lifted seek saved at", landed, flush=True)
        finally:
            adb("shell", "wm", "user-rotation", *rotation)
        wait_for(fullscreen, "full screen after rotation")
        tap("字幕与音轨")
        wait_for(lambda: bounds("关闭面板"), "subtitle sheet")
        back()
        wait_for(lambda: bounds("退出全屏"), "back to player")
        tap("选集")
        tap("第 2 集")
        wait_for(lambda: progress(1) > 500, "start second episode")
        print("PASS playback, seek, fullscreen, subtitle controls, episode change", flush=True)
        back()
        wait_for(lambda: bounds("返回首页") or bounds("← 返回首页"), "exit fullscreen")
        tap("← 返回首页")
        wait_for(lambda: bounds("我的书架"), "back to home")
        assert progress(0) == landed and progress(1) > 500
        print("PASS Android Back navigation and independent checkpoints")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--transcode", action="store_true")
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
