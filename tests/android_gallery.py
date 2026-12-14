"""Browse the local video gallery in the signed APK on a disposable portrait emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit
from urllib.request import Request

from notebook import HTTP

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from windows_cinema import prepare, seed
from windows_comic_upgrade import windows_host


def exercise(root, args):
    prepare(root, args.ffmpeg)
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

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        admin, paths = seed(guest, code, account)

        def progress(i):
            items = admin.call("/videos?id="+paths[i].split("/")[-1])
            return items[0]["progress"]["positionMs"]

        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, account)
        wait_for(lambda: bounds("我的书架"), "signed in")
        tap("视频")
        wait_for(lambda: bounds("我的片库"), "gallery")
        tap("观看记录")
        wait_for(lambda: bounds("关闭观看记录"), "history")
        adb("shell","input","keyevent","KEYCODE_BACK")
        wait_for(lambda: not bounds("关闭观看记录") and bounds("我的片库"), "history back")
        tap("继续观看《群山来信》")
        wait_for(lambda: progress(0) > 7200, "resume from work card")
        tap("← 返回视频库")
        wait_for(lambda: bounds("我的片库"), "return after resume")
        print("PASS Android watch history, Back and direct work resume", flush=True)
        tap("剧集")
        tap("选集《群山来信》")
        tap("设置封面")
        wait_for(lambda: bounds("自动取图"), "auto frame")
        tap("从影片取图")
        wait_for(lambda: bounds("取图预览"), "frame preview")
        tap("保存封面")
        wait_for(lambda: bounds("关闭影片详情") and not bounds("关闭封面设置"), "poster saved")
        req = Request(guest.base + "/api/v1" + paths[-1] + "/poster",
                      headers={"Authorization": "Bearer "+admin.token})
        with HTTP.open(req, timeout=10) as response:
            assert response.headers["x-poster-source"] == "custom" and response.read().startswith(b"\xff\xd8")
        print("PASS Android auto frame, preview and shared series poster", flush=True)
        tap("收藏剧集")
        wait_for(lambda: any(v.get("series", {}).get("favorite") for v in admin.call("/videos")),
                 "series favorite")
        tap("关闭影片详情")
        tap("我的收藏")
        tap("选集《群山来信》")
        tap("继续观看 · 第 1 季")
        wait_for(lambda: progress(0) > 7200, "resume video")
        tap("← 返回视频库")
        wait_for(lambda: bounds("选集《群山来信》"), "return from player")
        tap("全部")
        tap("上传视频")
        wait_for(lambda: bounds("收起管理工具"), "upload panel")
        tap("收起管理工具")
        tap("更多影视操作")
        tap("扫描与任务状态")
        wait_for(lambda: bounds("扫描视频目录"), "scan panel")
        print("PASS signed Android gallery, season, favorite, playback, return, upload and scan panels")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
