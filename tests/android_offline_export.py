"""Export offline notes with the signed app while its fixture server is stopped."""
import argparse
import json
from xml.etree import ElementTree
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def picker(adb):
    xml = adb("exec-out", "uiautomator", "dump", "/dev/tty")
    start, end = xml.find("<hierarchy"), xml.rfind("</hierarchy>")
    if start < 0 or end < start:
        return None
    for n in ElementTree.fromstring(xml[start:end+12]).iter("node"):
        if "documentsui" in n.get("package", "").lower() and n.get("enabled") == "true" and (
                n.get("resource-id") == "android:id/button1" or n.get("text", "").lower() in ("save", "保存")):
            return n.get("bounds")
    return None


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

    def save_file(extension):
        directory = "/sdcard/Download/"
        before = set(adb("shell", "ls", "-1", directory).splitlines())
        tap("保存文件")
        bounds = wait_for(lambda: picker(adb), "retry save")
        left, top, right, bottom = map(int, re.findall(r"\d+", bounds))
        adb("shell", "input", "tap", str((left+right)//2), str((top+bottom)//2))
        wait_for(lambda: visible("文件已保存"), "saved")
        after = set(adb("shell", "ls", "-1", directory).splitlines())
        name, = [f for f in after-before if re.fullmatch(r"阅读笔记( \(\d+\))?\." + extension, f)]
        raw = adb("exec-out", "cat", directory+name)
        assert len(raw.encode("utf8")) > 49152
        return raw

    with windows_host(root, args.host, setup=True) as (guest, code):
        account = dict(name="mobile", password=secrets.token_hex(12))
        client, path = prepare(guest, code, account)
        review = "追光🌙" * 6300
        client.call(path+"/review", "PUT", dict(body=review, revision=0))
        port = urlsplit(guest.base).port
        origin = "http://10.0.2.2:" + str(port)
        enter_room(adb, origin)
        sign_in(adb, account)
        for label in ("我的笔记", "导出与恢复笔记", "导出当前结果"):
            tap(label)
        md = save_file("md")
        assert "## 山海夜航" in md and "### 书评" in md and review in md
        print("PASS APK online Markdown saved to Android Downloads", flush=True)
        tap("关闭")
        tap("返回书架")
        for label in ("打开《山海夜航》", "工具", "下载到本机", "开始下载"):
            tap(label)
        wait_for(lambda: visible("打开《山海夜航》"), "download")
    enter_room(adb, origin, offline=True)
    tap("离线笔记")
    tap("导出当前结果")
    tap("保存文件")
    wait_for(lambda: picker(adb), "Android picker")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(lambda: visible("已取消保存"), "cancel")
    raw = save_file("json")
    data = json.loads(raw)
    assert data["format"] == "reader-rs.annotations" and data["version"] == 1
    assert data["books"] == [dict(title="山海夜航", id=path.split("/")[-1], review=dict(body=review))]
    print("PASS offline APK, system picker cancel and retry, multi-part Chinese JSON read back", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--adb", required=True)
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
