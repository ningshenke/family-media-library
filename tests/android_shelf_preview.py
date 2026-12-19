"""Exercise home shelf details and return positions on a disposable Android emulator."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from windows_comic_upgrade import windows_host
from windows_personal_shelf import prepare, seed


def exercise(root, args):
    adb = install_emulator_apk(args)
    prepare(root)
    if args.large:
        # Sort before the existing examples so the newest books stay put.
        for i in range(108):
            title = f"临川记 {i:03}"
            (root / "books" / (title + ".txt")).write_text(
                "第一章 " + title + "\n" + "远处有一座小桥。\n" * 160, encoding="utf8")

    def shown(label):
        return any(n.get("text") == label for n in controls(adb))

    def tap(label):
        tap_control(adb, "text", label)

    def back():
        adb("shell", "input", "keyevent", "KEYCODE_BACK")

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client, books = seed(guest, code, login)
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)

        def menus():
            return [n.get("text") for n in controls(adb)
                    if n.get("text", "").endswith("的更多操作")]

        def turn(reverse=False):
            covers = [n for n in controls(adb) if n.get("text", "").startswith("打开《")]
            bounds = [list(map(int, re.findall(r"\d+", n.get("bounds")))) for n in covers]
            left, top, _, bottom = bounds[0]
            right = max(b[2] for b in bounds)
            y = str((top + bottom) // 2)
            x, dest = (left+40, right-40) if reverse else (right-40, left+40)
            adb("shell", "input", "swipe", str(x), y, str(dest), y, "320")

        first = wait_for(menus, "visible title menus")
        if args.large:
            initial = client.call("/books?view=home&preview=0")
            assert initial["shelfGaps"] and books["临川记 000"].split("/")[-1] not in {
                b["id"] for b in initial["books"]}
        turn(reverse=args.large)
        second = wait_for(lambda: group if (group := menus()) and not set(group).intersection(first)
                          else None, "second batch")
        if args.large:
            assert "临川记 000的更多操作" in second
        assert len(second) >= 2
        title = second[0].removesuffix("的更多操作")
        tap(second[0])
        wait_for(lambda: shown("开始阅读"), "details for unread book")
        assert client.call(books[title])["revision"] == 0
        tap("开始阅读")
        wait_for(lambda: any(n.get("text", "").startswith("第一章 " + title) for n in controls(adb)), "reader")
        assert client.call(books[title])["revision"] == 1
        back()
        wait_for(lambda: second[1] in menus(), "neighbor after system Back")
        tap(second[1])
        tap("关闭作品详情")
        wait_for(lambda: second[1] in menus(), "unchanged page after closing details")
        assert client.call(books[second[1].removesuffix("的更多操作")])["revision"] == 0
        print("PASS Android home swipe, menu, read, system Back to neighbor and no false read")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--large", action="store_true")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
