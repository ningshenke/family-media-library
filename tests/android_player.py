"""Browse music and audiobooks with native playback in the signed APK on a disposable portrait emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from windows_sound import add_lyrics, prepare, seed
from windows_comic_upgrade import windows_host


def exercise(root, args):
    prepare(root)
    add_lyrics(root)
    adb = install_emulator_apk(args)

    def bounds(label,exact=False):
        for n in controls(adb):
            text=n.get("text") or n.get("content-desc") or ""
            if (text==label if exact else text.startswith(label)):
                x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
                if right > x and bottom > y:
                    return x, y, right, bottom

    def tap(label,exact=False):
        x, y, right, bottom = wait_for(lambda: bounds(label,exact), label, 16)
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    def playing(title):
        session = adb("shell", "dumpsys", "media_session")
        return "PLAYING(3)" in session and any(title in line and "description=" in line
                                               for line in session.splitlines())

    def position():
        session=adb("shell","dumpsys","media_session")
        state=re.search(r"state=(?:PLAYING|PAUSED)\(\d+\), position=(\d+)",session)
        return int(state.group(1)) if state else -1

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        seed(guest, code, account)
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds("书房导航"), "signed in")
        tap("音乐")
        tap("继续收听《潮声》")
        wait_for(lambda: playing("潮声"), "native player", 18)
        adb("shell","cmd","media_session","dispatch","pause")
        wait_for(lambda: bounds("本地封面 · 港湾"), "cover")
        wait_for(lambda: bounds("歌词 · 沿着海岸"), "lyric")
        # Exercise the control surface itself, including the controls drawn as icons.
        before = position()
        left,top,right,bottom = bounds("本地封面 · 港湾")
        y = str((top+bottom)//2)
        start, end = str(left+(right-left)//5), str(right-(right-left)//5)
        adb("shell","input","swipe",end,y,start,y,"270")
        wait_for(lambda: bounds("返回封面") and bounds("0:15　潮声又起"), "swipe to lyrics")
        adb("shell","input","swipe",start,y,end,y,"270")
        wait_for(lambda: bounds("本地封面 · 港湾") and not bounds("返回封面"), "swipe to cover")
        assert abs(position()-before)<500 and bounds("播放", True)
        print("PASS horizontal swipes leave the paused track at its original position", flush=True)
        tap("前进 15 秒")
        wait_for(lambda: abs(position()-before-15000)<700, "skip ahead")
        tap("后退 15 秒")
        wait_for(lambda: abs(position()-before)<700, "skip back")
        tap("歌词 ·")
        tap("0:15　潮声又起")
        wait_for(lambda: abs(position()-15000)<700, "lyric seek")
        wait_for(lambda: bounds("返回封面") and bounds("播放", True), "paused with lyrics")
        x,y,r,b=bounds("0:15　潮声又起")
        tx=str((x+r)//2)
        adb("shell","input","swipe",tx,str(b+80),tx,str(max(140,y-100)),"350")
        wait_for(lambda: bounds("回到当前歌词"), "browse lyrics")
        tap("回到当前歌词")
        wait_for(lambda: bounds("0:15　潮声又起") and not bounds("回到当前歌词"), "follow lyric")
        tap("跳转到时间")
        wait_for(lambda: any(n.get("class")=="android.widget.EditText" and n.get("focused")=="true"
                             for n in controls(adb)), "time field focused")
        adb("shell","input","text","0:21")
        wait_for(lambda: bounds("0:21", True), "entered timestamp")
        tap("跳转",exact=True)
        wait_for(lambda: abs(position()-21000)<700, "specified timestamp")
        wait_for(lambda: bounds("0:21　听，远处的汽笛"), "lyric on new time")
        tap("播放速度")
        tap("1.25×")
        wait_for(lambda: bounds("播放速度 · 1.25×"), "speed")
        tap("睡眠定时")
        tap("播完本曲")
        wait_for(lambda: bounds("睡眠定时 · 播完本曲"), "timer")
        tap("睡眠定时")
        tap("关闭定时")
        tap("播放模式")
        tap("列表循环")
        wait_for(lambda: bounds("播放模式 · 列表循环"), "queue mode")
        print("PASS cover, pause, +/-15, lyric and time seek, rate, sleep, loop", flush=True)
        tap("下一首")
        tap("播放",exact=True)
        wait_for(lambda: playing("林间"), "next and play")
        adb("shell","cmd","media_session","dispatch","pause")
        wait_for(lambda: bounds("本地封面 · 清晨") and not bounds("返回封面"), "next and new cover")
        adb("shell","wm","user-rotation","lock","1")
        try:
            wait_for(lambda: bounds("选曲") and bounds("本地封面 · 清晨"), "landscape")
            tap("播放",exact=True)
            wait_for(lambda: playing("林间") and position()>0, "resume in landscape")
            adb("shell","cmd","media_session","dispatch","pause")
            settled=position()
            adb("shell","wm","user-rotation","lock","0")
            wait_for(lambda: bounds("本地封面 · 清晨") and bounds("播放",True), "portrait")
            assert abs(position()-settled)<700
        finally:
            adb("shell","wm","user-rotation","free")
        tap("选曲")
        tap("1　潮声")
        wait_for(lambda: playing("潮声"), "choose song")
        adb("shell","cmd","media_session","dispatch","pause")
        wait_for(lambda: bounds("返回封面"),"lyrics on return")
        tap("返回封面")
        wait_for(lambda: bounds("本地封面 · 港湾"),"selected cover")
        tap("收起播放器")
        adb("shell","cmd","media_session","dispatch","play")
        wait_for(lambda: playing("潮声") and bounds("书房导航"),"still playing while browsing")
        print("PASS switch track, rotation, same queue, library", flush=True)
        tap("我的", exact=True)
        tap("有声书")
        tap("在听")
        tap("查看章节《山居笔记》")
        tap("1 第001章")
        wait_for(lambda: playing("第001章"), "book")
        adb("shell","cmd","media_session","dispatch","pause")
        wait_for(lambda: bounds("本地封面 · 山居笔记"), "book cover")
        tap("选章")
        tap("输入章名或序号")
        adb("shell","input","text","55")
        tap("55　第055章")
        wait_for(lambda: playing("第055章"),"choose chapter")
        adb("shell","cmd","media_session","dispatch","pause")
        tap("更多播放操作")
        tap("停止并关闭")
        wait_for(lambda: bounds("书房导航") and not playing("第055章"), "stop")
        print("PASS cover, search in 55 chapters and stop")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
