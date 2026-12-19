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
    if args.extend:
        args.spanning = True
    if args.spanning:
        args.continuation = True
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
            wait_for(lambda: any("第001句" in n.get("text", "") for n in controls(adb)), "opening body")
            tap("排版")
        else:
            tap("阅读")
            tap("工具")
        tap("专注阅读")
        wait_for(lambda: not visible("工具"), "hidden reading dock")
        size = re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1]
        x, y = str(int(size[0]) // 4), str(int(size[1]) // 4)
        if args.spanning:
            # The joined opening has no button between the title and the text.
            # Select the number on the fourth line of this API 35 fixture.
            assert size == ("1080", "2340") and "440" in adb("shell", "wm", "density")
            x, y = "364", "582"
        adb("shell", "input", "swipe", x, y, x, y, "750")
        wait_for(lambda: visible("高亮"), "Android long press selection")
        if args.spanning:
            # Drag the left handle of "004" up to the last word of the title.
            adb("shell", "input", "swipe", "289", "659", "275", "246", "1010")
            def clear_toolbar():
                for control in controls(adb):
                    if control.get("text") == "高亮":
                        top = int(re.findall(r"\d+", control.get("bounds"))[1])
                        return top > 850
                return False
            wait_for(clear_toolbar, "reader controls below system copy/share menu")
        if args.extend:
            tap("续选")
            wait_for(lambda: visible("选到屏末"), "excerpt picker")
            # The excerpt is the only scrollable surface. Keep the original
            # chapter and its saved reading position beneath the modal.
            for _ in range(4):
                adb("shell", "input", "swipe", "526", "1670", "526", "610", "560")
            tap("选到屏末")
            for label in ("少选一个字", "多选一个字"):
                attribute = "text" if visible(label) else "content-desc"
                tap_control(adb, attribute, label)
        tap("高亮")
        endpoint = "/me/annotations?book=" + path.split("/")[-1]
        note, = wait_for(lambda: client.call(endpoint)["items"], "saved Android highlight")
        expected = 1 if args.continuation else 0
        raw = client.call(path + "/pages/" + str(expected))["text"]
        if args.spanning:
            heading = client.call(path + "/pages/0")["text"]
            first, second = note["parts"][:2]
            assert first["page"] == 0 and first["offset"] == 4 and first["quote"] == heading[4:]
            assert second["page"] == 1 and second["offset"] == 0 and second["quote"] == raw[:second["endOffset"]]
            if args.extend:
                assert len(note["parts"]) >= 3 and len(note["quote"]) > 500
                assert "".join(part["quote"] for part in note["parts"]) == note["quote"]
                for part in note["parts"]:
                    text = client.call(path + "/pages/" + str(part["page"]))["text"]
                    assert text[part["offset"]:part["endOffset"]] == part["quote"]
                print("PASS extended selection", len(note["quote"]), "scalars in", len(note["parts"]), "parts")
            else:
                assert note["quote"] == first["quote"] + second["quote"] and note["quote"].endswith("第004")
                print("PASS drag across storage pages with native copy menu and no divider in original quote")
        else:
            assert note["page"] == expected and note["quote"] == raw[note["offset"]:note["endOffset"]]
        assert note["color"] == "amber" and note["quote"].strip() and not note["note"]
        assert not visible("工具")
        print("PASS signed WebView long press in focus mode and matching server highlight", flush=True)
        adb("shell", "input", "tap", x, y)
        wait_for(lambda: visible("编辑笔记"), "editing highlight by tap")
        # WebView exposes aria-pressed colors as ToggleButton.
        tap_control(adb, "text", "浅蓝")
        if args.keyboard:
            # Tap the actual WebView textarea. The input method must remain
            # visible until we tap Save, without pressing Back or scrolling.
            edit = next(n for n in controls(adb) if n.get("class") == "android.widget.EditText")
            left, top, right, bottom = map(int, re.findall(r"\d+", edit.get("bounds")))
            adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))
            def typing():
                return "mInputShown=true" in adb("shell", "dumpsys", "input_method")
            wait_for(typing, "visible Android input method")
            adb("shell", "input", "text", "harbor37")
            wait_for(lambda: visible("harbor37"), "draft in the focused note editor")
            assert typing()
        tap("保存笔记")
        wait_for(lambda: client.call(endpoint)["items"][0]["color"] == "blue", "edited color")
        assert len(client.call(endpoint)["items"]) == 1 and not visible("工具")
        if args.keyboard:
            assert client.call(endpoint)["items"][0]["note"] == "harbor37"
            wait_for(lambda: not typing(), "input method hidden after saving")
            print("PASS inline save with Android keyboard open, correct draft and dismissal", flush=True)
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
    parser.add_argument("--spanning", action="store_true")
    parser.add_argument("--extend", action="store_true", help="Extend the selected heading across multiple screens")
    parser.add_argument("--keyboard", action="store_true", help="Requires an emulator with an on-screen keyboard")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
