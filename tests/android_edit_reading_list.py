"""Drag books in a named list using touch input in a disposable Android emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from group_reading import prepare
from offline_reading_run import endpoint, seed
from windows_comic_upgrade import windows_host


def stable_buttons(adb):
    def tap(label):
        # After sign-in the home navigation settles as the catalog arrives.
        # Target the button itself, never a surrounding View with the same text.
        previous = None

        def locate():
            nonlocal previous
            for node in controls(adb):
                title = node.get("text") or node.get("content-desc") or ""
                if title != label and not (label == "路上读" and title.startswith(label+" ")):
                    continue
                if node.get("class") != "android.widget.Button" or node.get("enabled") != "true":
                    continue
                bounds = node.get("bounds")
                if bounds and bounds != "[0,0][0,0]":
                    if previous == bounds:
                        return bounds
                    previous = bounds
                    return None
            previous = None
            return None

        press(wait_for(locate, label, 45))

    def press(bounds):
        x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))

    return tap


def drag_first_to_third(adb):
    def grips():
        nodes = controls(adb)
        handles = [n.get("bounds") for n in nodes
                   if "按上下键移动" in (n.get("text", "") + n.get("content-desc", ""))]
        return handles if len(handles) >= 3 else None

    def center(bounds):
        x, y, right, bottom = map(int, re.findall(r"\d+", bounds))
        return [str((x+right)//2), str((y+bottom)//2)]

    bounds = wait_for(grips, "drag handles")
    adb("shell", "input", "swipe", *center(bounds[0]), *center(bounds[2]), "650")


def exercise(root, args):
    adb = install_emulator_apk(args)

    tap = stable_buttons(adb)

    login = dict(name="sample", password=secrets.token_hex(12))
    prepare(root)
    with windows_host(root, args.host, setup=True) as (guest, code):
        client, files = seed(guest, code, login)
        recent = client.call(endpoint)
        fields = dict(owner=recent["owner"], revision=recent["revision"])
        client.call(endpoint + "/lists", "POST", dict(owner=fields["owner"], change=dict(
            op="save", name="路上读", revision=fields["revision"])))
        client.call(endpoint, "POST", dict(fields, change=dict(op="forget")))
        origin = "http://10.0.2.2:" + str(urlsplit(guest.base).port)
        enter_room(adb, origin)
        sign_in(adb, login)
        for label in ("我的", "我的文件", "连读清单", "整理"):
            tap(label)

        drag_first_to_third(adb)

        def shows(text):
            return any(text in node.get("text", "") for node in controls(adb))

        wait_for(lambda: shows("第 3 / 5 项"), "drag moved the selection")
        tap("移出")
        wait_for(lambda: shows("待移出 1 项"), "draft removal")
        tap("撤销")
        tap("保存更改")

        def changed():
            row = client.call(endpoint+"/lists?copies=true")["lists"][0]
            return row if row["start"] == 2 else None

        ordered = wait_for(changed, "saved reordered list")["list"]["items"]
        assert [item[0] for item in ordered] == [files[i]["id"] for i in (1, 2, 0, 3, 4)]
        tap("连读清单")
        tap("路上读")
        wait_for(lambda: shows("第1篇短文"), "return to first book at third position")
        print("PASS Android touch reorder, remove, undo, save and open book by identity")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
