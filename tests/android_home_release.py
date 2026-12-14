"""Resume a cross-album queue via the signed APK on a disposable emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from audio_uploads import sample
from music_lists import detail, edit
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)
    for album, song, seconds in [("海岸", "潮声", 121), ("山林", "晚风", 122)]:
        folder = root / "music" / album
        folder.mkdir(parents=True)
        (folder / (song + ".wav")).write_bytes(sample(seconds))
    (root / "books").mkdir()
    (root / "books" / "夜读.txt").write_text("第一章 雨夜\n" + "小径很长。\n" * 200, encoding="utf8")
    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(10))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
        client.call("/books/scan", "POST")
        book, = client.call("/books")
        client.call("/books/"+book["id"]+"/progress", "PUT", dict(page=0, offset=0, revision=0))
        client.call("/music/scan", "POST")
        ids = {t["title"]: t["id"] for album in client.call("/music/albums")["albums"]
               for t in client.call("/music/albums/" + album["id"])["tracks"]}
        for track in ("晚风", "潮声"):
            edit(client, "queue", "add", track=ids[track])
        grant = client.call("/music/queue/play", "POST", {})
        player = Client(guest.base, grant["control"])
        revision = player.call("/music/player")["progress"]["revision"]
        player.call("/music/player", "PUT", dict(chapter=ids["晚风"], positionMs=13000,
                                                 durationMs=122000, revision=revision))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)

        def card():
            for n in controls(adb):
                if any("继续收听" in n.get(k, "") and "晚风" in n.get(k, "") for k in ("text", "content-desc")):
                    return n.get("bounds")

        def playing(title):
            output = adb("shell", "dumpsys", "media_session")
            return "PLAYING(3)" in output and any(
                title in line and "description=" in line for line in output.splitlines())

        def mini(title):
            for n in controls(adb):
                if any("打开播放器" in n.get(k, "") and title in n.get(k, "") for k in ("text", "content-desc")):
                    return n.get("bounds")

        def tap(bounds):
            left, top, right, bottom = map(int, re.findall(r"\d+", bounds))
            adb("shell", "input", "tap", str((left+right)//2), str((top+bottom)//2))

        try:
            wait_for(lambda: any("最近入库" in (n.get("text") or "") for n in controls(adb)), "music arrivals")
            def label(title):
                for node in controls(adb):
                    if title in (node.get("text"), node.get("content-desc")):
                        return node.get("bounds")

            music_box = wait_for(card, "home queue shortcut")
            reading_box = wait_for(lambda: label("继续阅读"), "book shortcut")
            # Compare rendered control bounds, not only DOM order.
            assert int(re.findall(r"\d+", music_box)[3]) <= int(re.findall(r"\d+", reading_box)[1])
            print("PASS newer music above the book on Android", flush=True)
            tap(wait_for(lambda: label("最近使用"), "recent activity button"))
            wait_for(lambda: label("关闭最近使用"), "recent activity panel")
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            wait_for(lambda: not label("关闭最近使用"), "system back dismisses panel")
            tap(wait_for(lambda: label("最近使用"), "reopen activity panel"))
            wait_for(lambda: label("关闭最近使用"), "reopened activity panel")
            tap(wait_for(card, "activity queue card"))
            print("PASS signed APK recent activity, system Back and queue shortcut", flush=True)
            wait_for(lambda: playing("晚风"), "native playback")
            # Media3 updates the native SeekBar continuously. Android's UI
            # dump waits for idle, so navigate with Back while playing.
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            wait_for(lambda: mini("晚风"), "mini player")
            assert playing("晚风")
            print("PASS native player minimized without stopping", flush=True)
            tap_control(adb, "text", "书库")
            wait_for(lambda: mini("晚风"), "mini player across navigation")
            tap_control(adb, "text", "暂停")
            wait_for(lambda: "PAUSED(2)" in adb("shell", "dumpsys", "media_session"), "mini pause")
            tap_control(adb, "text", "播放")
            wait_for(lambda: playing("晚风"), "mini resume")
            tap(wait_for(lambda: mini("晚风"), "full player button"))
            wait_for(lambda: any("ListeningActivity" in line and "topResumedActivity" in line
                                 for line in adb("shell", "dumpsys", "activity", "activities").splitlines()),
                     "reopen native player")
            adb("shell", "cmd", "media_session", "dispatch", "pause")
            wait_for(lambda: any(n.get("text") == "收起播放器" for n in controls(adb)), "native player controls")
            print("PASS mini pause, resume and expand", flush=True)
            wait_for(lambda: client.call("/home")["audio"][0]["positionMs"] > 13000, "resume offset")
            adb("shell", "cmd", "media_session", "dispatch", "next")
            adb("shell", "cmd", "media_session", "dispatch", "play")
            wait_for(lambda: playing("潮声"), "cross-album queue successor")
            assert [r["title"] for r in detail(client)["tracks"]] == ["晚风", "潮声"]
            adb("shell", "input", "keyevent", "KEYCODE_BACK")
            wait_for(lambda: mini("潮声"), "system next updates mini title")
            tap_control(adb, "text", "上一首")
            wait_for(lambda: playing("晚风"), "mini previous")
            tap_control(adb, "text", "停止播放")
            wait_for(lambda: not playing("晚风") and not mini("晚风"), "mini stop")
            print("PASS signed APK home, native mini controls, full player and cross-album system next")
        finally:
            adb("shell", "am", "force-stop", "dev.readerrs.app")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True, help="Disposable Android emulator serial")
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as directory:
        exercise(Path(directory).resolve(), parser.parse_args())
