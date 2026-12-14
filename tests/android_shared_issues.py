"""Choose a shared content ID on a disposable Android WebView and open the requested chapter."""
import argparse
from pathlib import Path
import secrets
import shutil
import tempfile
from urllib.parse import urlsplit

from android_comic_release import controls, sign_in, wait_for
from android_session import enter_room, install_emulator_apk, tap_control
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, args):
    adb = install_emulator_apk(args)
    folder = prepare(root, 12)
    shutil.copyfile(folder / "第006话.cbz", folder / "第010话.cbz")

    def labels():
        return {n.get("text") for n in controls(adb)}

    with windows_host(root, args.host, setup=True) as (guest, code):
        login = dict(name="mobile", password=secrets.token_hex(12))
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=90)["failed"]
        chapters = client.call("/comic-series")[0]["chapters"]
        assert chapters[6]["book"] == chapters[10]["book"]
        path = "/books/" + chapters[6]["book"]
        client.call(path + "/progress", "PUT", dict(page=1, revision=0))
        enter_room(adb, "http://10.0.2.2:" + str(urlsplit(guest.base).port))
        sign_in(adb, login)
        tap_control(adb, "text", "继续阅读")
        wait_for(lambda: {"第006话", "第010话"} <= labels(), "both chapter choices")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        wait_for(lambda: "继续阅读" in labels(), "Back to the same work")
        assert client.call(path)["revision"] == 1
        tap_control(adb, "text", "继续阅读")
        tap_control(adb, "text", "第010话")
        wait_for(lambda: {"第010话", "2 / 3"} <= labels(), "second alias on the saved page")
        assert client.call(path)["page"] == 1
        print("PASS Android shared content choice, safe Back, second location and saved page")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--adb", default="adb")
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
