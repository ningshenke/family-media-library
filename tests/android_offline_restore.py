"""Restore a saved review offline with the signed app while its fixture server is stopped."""
import argparse
import json
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

import notebook_restore
from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)

    def tap(label):
        def find():
            return next((n.get("bounds") for n in controls(adb) if label in (
                n.get("text", "").strip(), n.get("content-desc", "").strip()) and n.get("enabled") == "true"), None)
        left, top, right, bottom = map(int, re.findall(r"\d+", wait_for(find, label)))
        adb("shell", "input", "tap", str((left+right)//2), str((top+bottom)//2))

    def visible(label):
        return any(label in n.get("text", "") for n in controls(adb))

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, account)
        # Export one record then clear it before downloading the book.
        client.call(path+"/review", "PUT", dict(body="初读备忘", revision=0))
        doc = client.call("/me/notebook/export?book=" + path.split("/")[-1])
        client.call(path+"/review", "PUT", dict(body="", revision=1))
        notebook_restore.FILENAME = "Notes" + secrets.token_hex(4) + ".json"
        local = root / notebook_restore.FILENAME
        local.write_text(json.dumps(doc, ensure_ascii=False), "utf8")
        adb("push", str(local), "/sdcard/Download/" + local.name)
        port = urlsplit(guest.base).port
        origin = "http://10.0.2.2:" + str(port)
        enter_room(adb, origin)
        sign_in(adb, account)
        for label in ("打开《山海夜航》", "工具", "下载到本机", "开始下载"):
            tap(label)
        wait_for(lambda: visible("打开《山海夜航》"), "download")
    enter_room(adb, origin, offline=True)
    tap("离线笔记")
    tap("从 JSON 恢复")
    def file_button():
        for n in controls(adb):
            if n.get("clickable") == "true" and any(x in n.get("text", "").lower()
                    for x in ("choose file", "no file chosen", "选择文件", "未选择文件")):
                return n.get("bounds")
    x, y, right, bottom = map(int, re.findall(r"\d+", wait_for(file_button, "file field")))
    adb("shell", "input", "tap", str((x+right)//2), str((y+bottom)//2))
    notebook_restore.pick_file(adb)
    tap("预览记录")
    wait_for(lambda: visible("初读备忘"), "archive preview")
    tap("选中本组新增")
    tap("恢复所选（1）")
    wait_for(lambda: visible("已恢复 1 条"), "saved")
    tap("关闭")
    enter_room(adb, origin, offline=True)
    tap("离线笔记")
    tap("书评")
    wait_for(lambda: visible("初读备忘"), "restored review after cold restart")
    print("PASS offline APK file picker, preview, apply and cold start", flush=True)
    with windows_host(root, args.host, port=port) as (guest, _):
        client.base = guest.base
        wait_for(lambda: client.call(path+"/review")["body"] == "初读备忘", "reconnection", 90)
        assert client.call(path+"/review")["revision"] == 3
        print("PASS automatic sync after reconnect with current revision")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
