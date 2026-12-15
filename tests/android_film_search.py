"""Check the release APK's search and season picker on a disposable emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_film_search import prepare_catalog, seed_catalog


def exercise(root, args):
    adb = install_emulator_apk(args)
    prepare_catalog(root, args.ffmpeg)

    def find(prefix):
        for n in controls(adb):
            label = n.get("text") or n.get("content-desc") or ""
            if (prefix and label.startswith(prefix)) or (not prefix and n.get("class") == "android.widget.EditText"):
                return n.get("bounds")

    def tap(prefix):
        bounds = wait_for(lambda: find(prefix), prefix or "search field")
        x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, episodes, cuts, _ = seed_catalog(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap("版本 · 群山回响")
        wait_for(lambda: find("继续观看 · 导演版"), "home edition details")
        tap("先选后播")
        tap("选择 院线版")
        wait_for(lambda: find("播放 · 院线版"), "preview other cut")
        assert client.call("/videos?id=" + cuts[0])[0]["progress"]["revision"] == 0
        tap("先选后播")
        wait_for(lambda: find("继续观看 · 导演版"), "restore default cut")
        print("PASS edition preview without playback and return to suggested cut", flush=True)
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("继续观看《群山回响》")

        def cut_position(index):
            return client.call("/videos?id=" + cuts[index])[0]["progress"]["positionMs"]

        wait_for(lambda: cut_position(1) > 12500, "home playback of director cut")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("版本 · 群山回响"), "Back to home")
        assert cut_position(0) == 0
        print("PASS home edition panel, Back, playback and independent position", flush=True)
        tap("版本 · 群山回响")
        tap("从头播放 · 导演版")
        wait_for(lambda: 500 < cut_position(1) < 11000, "restart the selected cut")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("版本 · 群山回响"), "Back after restart")
        saved = cut_position(1)
        assert 0 < saved < 12000 and cut_position(0) == 0
        print("PASS explicit restart and independent cut progress", flush=True)
        tap("影视")
        edition = "继续观看《群山回响》 导演版"
        bounds = wait_for(lambda: find(edition), "current cut")
        left, top, right, bottom = map(int, re.findall(r"\d+", bounds))
        y = str((top+bottom)//2)
        adb("shell", "input", "swipe", str(right-80), y, str(left+80), y, "320")
        wait_for(lambda: find("继续观看《群山来信》 第 2 季 第 1 集"), "latest episode")
        tap("选集 · 群山来信")
        wait_for(lambda: find("继续观看 · 第 2 季 第 1 集"), "current season from banner")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        tap("上一部")
        tap("版本 · 群山回响")
        wait_for(lambda: find("继续观看 · 导演版"), "cut from banner")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        assert cut_position(1) == saved and cut_position(0) == 0
        tap(edition)
        wait_for(lambda: cut_position(1) > saved+400, "same version from gallery")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("我的片库"), "Back to gallery")
        assert cut_position(0) == 0
        print("PASS same director cut from video gallery, other version untouched", flush=True)
        tap("")
        adb("shell", "input", "text", "S01E02")
        adb("shell", "input", "keyevent", "KEYCODE_ENTER")
        # The visual count is omitted by WebView accessibility. Inspect the
        # matching work and both excluded movies in the same view instead.
        def filtered():
            labels = {n.get("text") or n.get("content-desc") for n in controls(adb)}
            return {"S01E02", "选集《群山来信》"} <= labels and not {"群山回响", "群山余晖"} & labels

        wait_for(filtered, "live episode filter")
        tap("搜全库")
        tap("选集 ·")
        wait_for(lambda: find("播放 · 第 1 季 第 2 集"), "specific episode")
        tap_control(adb, "text", "第 2 季")
        tap("选集选项")
        tap("在看 1 集")
        wait_for(lambda: find("播放 第 1 集"), "watching filter")
        assert not find("播放 第 2 集")
        tap("选集选项")
        assert not find("在看 1 集") and find("播放 第 1 集") and not find("播放 第 2 集")
        tap("选集选项")
        tap("未看 1 集")
        wait_for(lambda: find("播放 第 2 集"), "unseen filter")
        assert not find("播放 第 1 集")
        # The WebView reports both tabs as non-checkable. Assert the actual
        # season and episode against the saved video ID below.
        tap_control(adb, "text", "播放 第 2 集", button=True)

        def progress(index):
            return client.call("/videos?id=" + episodes[index]["id"])[0]["progress"]["positionMs"]

        wait_for(lambda: progress(3) > 500, "playing the chosen episode")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("搜索结果"), "Back to results")
        assert find("S01E02") and progress(1) == 0 and progress(2) == 17000
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("我的片库"), "Back to filtered gallery")
        wait_for(filtered, "restored episode filter")
        print("PASS Android scoped search, two Back actions, precise episode, season switch, playback, Back and independent positions")
        tap("切换到列表")
        wait_for(lambda: find("切换到海报墙"), "gallery list view")
        tap("播放《群山来信》 · 第 1 季 第 2 集")
        wait_for(lambda: progress(1) > 500, "matching episode shortcut")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: find("切换到海报墙"), "return to list")
        wait_for(filtered, "search after playback")
        assert progress(2) == 17000
        tap("切换到海报墙")
        wait_for(lambda: find("切换到列表"), "return to poster view")
        print("PASS list mode, precise quick play, search on return and poster mode")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
