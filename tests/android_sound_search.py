"""Verify family search and Media3 identity on a disposable Android emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from audio_uploads import sample
from music_lists import detail
from windows_comic_upgrade import windows_host
from windows_sound import prepare, seed


def exercise(root, args):
    adb = install_emulator_apk(args)
    prepare(root)
    for i, (kind, names) in enumerate([("music", ["Dawn", "Twilight"]), ("audiobooks", ["Part One", "Part Two"])]):
        folder = root / kind / "Radio"
        folder.mkdir()
        for j, name in enumerate(names):
            (folder / (name+".wav")).write_bytes(sample(113+i*2+j))

    def find(prefix):
        for n in controls(adb):
            label = n.get("text") or n.get("content-desc") or ""
            if (prefix and label.startswith(prefix)) or (not prefix and n.get("class") == "android.widget.EditText"):
                x, y, right, bottom = map(int, re.findall(r"\d+", n.get("bounds")))
                if right > x and bottom > y:
                    return str((x+right)//2), str((y+bottom)//2)

    def tap(prefix):
        adb("shell", "input", "tap", *wait_for(lambda: find(prefix), prefix or "search"))

    def playing(title):
        status = adb("shell", "dumpsys", "media_session")
        return "PLAYING(3)" in status and any(title in line and "description=" in line for line in status.splitlines())

    def back():
        adb("shell", "input", "keyevent", "KEYCODE_BACK")

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, books, _, _ = seed(guest, code, account)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        tap("")
        adb("shell", "input", "text", "Radio")
        adb("shell", "input", "keyevent", "KEYCODE_ENTER")
        before = detail(client)
        tap("选曲 · Radio")
        tap("2 Twilight")
        wait_for(lambda: playing("Twilight"), "native song")
        back()
        wait_for(lambda: find("正在播放"), "live search item")
        assert detail(client)["revision"] != before["revision"]
        revision = detail(client)["revision"]
        tap("Twilight")

        def native_player():
            # Playback updates the time continuously, so a UI idle dump can time out.
            activity = adb("shell", "dumpsys", "activity", "activities")
            return any("topResumedActivity=" in line and "dev.readerrs.app/.ListeningActivity" in line
                       for line in activity.splitlines())

        wait_for(lambda: native_player() and playing("Twilight"), "reopen Media3 queue")
        assert detail(client)["revision"] == revision
        print("PASS Android search track, live identity and queue retained on reopen", flush=True)
        adb("shell", "cmd", "media_session", "dispatch", "pause")
        back()
        tap("有声书")
        tap("选章 · Radio")
        tap("2 Part Two")
        wait_for(lambda: playing("Part Two"), "native chapter")
        route = "/audiobooks/" + books["Radio"] + "/chapters"
        time.sleep(2)  # A nonzero checkpoint distinguishes a real pause from opening the chapter.
        adb("shell", "cmd", "media_session", "dispatch", "pause")

        def paused_chapter():
            saved = client.call(route)["listen"]
            return saved["lastTitle"] == "Part Two" and saved["positionMs"] > 1000

        wait_for(paused_chapter, "server progress")
        back()
        wait_for(lambda: find("已暂停"), "return to chapter result")
        print("PASS Android selected chapter, Media3 pause, return to results and saved chapter")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
