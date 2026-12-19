"""Use the signed APK and an isolated API 35 emulator to select real WebView text."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare
from windows_chapter_opening import sample


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(text):
        tap_control(adb, "text", text, button=True)

    def visible(text):
        return any(n.get("text") == text for n in controls(adb))

    account = dict(name="mobile", password=secrets.token_hex(13))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client, path = (sample if args.continuation else prepare)(guest, code, account)
        initial = client.call(path)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, account)
        if args.continuation:
            tap_control(adb, "text", "继续阅读")
            wait_for(lambda: visible("进入正文"), "chapter opening")
            tap("排版")
        else:
            tap("阅读")
            tap("工具")
        tap("专注阅读")
        wait_for(lambda: not visible("工具"), "hidden reading dock")
        size = re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1]
        x, y = str(int(size[0]) // 4), str(int(size[1]) // 4)
        adb("shell", "input", "swipe", x, y, x, y, "750")
        wait_for(lambda: visible("高亮"), "Android long press selection")
        tap("高亮")
        endpoint = "/me/annotations?book=" + path.split("/")[-1]
        note, = wait_for(lambda: client.call(endpoint)["items"], "saved Android highlight")
        expected = 1 if args.continuation else 0
        raw = client.call(path + "/pages/" + str(expected))["text"]
        assert note["page"] == expected and note["quote"] == raw[note["offset"]:note["endOffset"]]
        assert note["color"] == "amber" and note["quote"].strip() and not note["note"]
        assert not visible("工具")
        print("PASS signed WebView long press in focus mode and matching server highlight", flush=True)
        adb("shell", "input", "tap", x, y)
        wait_for(lambda: visible("编辑笔记"), "editing highlight by tap")
        # WebView exposes aria-pressed colors as ToggleButton.
        tap_control(adb, "text", "浅蓝")
        tap("保存笔记")
        wait_for(lambda: client.call(endpoint)["items"][0]["color"] == "blue", "edited color")
        assert len(client.call(endpoint)["items"]) == 1 and not visible("工具")
        if args.continuation:
            state = client.call(path)
            assert all(state[k] == initial[k] for k in ("page", "offset", "revision"))
            print("PASS continuation note keeps the reading position")
        print("PASS direct edit, new color persisted and still in focus")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--continuation", action="store_true")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
