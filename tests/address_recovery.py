"""Recover pending reading positions after moving a synthetic library, using one dedicated emulator."""
import argparse
from copy import copy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import secrets
import shutil
import subprocess
import tempfile
import time
from urllib.parse import urlencode, urlsplit

from android_session import enter_room, install_emulator_apk, run_webview, tap_control
from notebook import Client, instance


def origin(base):
    return "http://10.0.2.2:" + str(urlsplit(base).port)


def launcher(adb):
    adb("shell", "am", "force-stop", "dev.readerrs.app")
    adb("shell", "am", "start", "-W", "-n", "dev.readerrs.app/.MainActivity")


def screen(adb, text):
    for _ in range(15):
        xml = adb("exec-out", "uiautomator", "dump", "/dev/tty")
        if text in xml:
            return
        time.sleep(.15)
    raise AssertionError("Expected device text: " + text)


def exercise(root, args):
    admin_login = dict(name="馆员", password=secrets.token_urlsafe(22))
    member = dict(name="成员", password=secrets.token_urlsafe(22))
    previous = copy(args)
    previous.apk = args.old_apk or args.apk
    adb = install_emulator_apk(previous)

    def view(base, auth, action, enter=False):
        run_webview(args, adb, base, auth, "android_address_recovery.cjs", enter, (action,))

    def select_source(old):
        launcher(adb)
        tap_control(adb, "text", "换址后找回旧下载")
        tap_control(adb, "text", "选择旧地址")
        tap_control(adb, "text", origin(old))

    def choose_source(old):
        select_source(old)
        tap_control(adb, "text", "核对待同步的阅读位置")

    source = root / "source"
    source.mkdir()
    with instance(source, args.image) as (guest, box):
        code = subprocess.check_output(["docker","exec",box,"reader-rs-server","setup-code"],text=True).strip()
        admin = Client(guest.base, guest.call("/auth/setup","POST",dict(admin_login,code=code))["token"])
        admin.call("/users","POST",member)
        ids = []
        for title in ("过桥","归帆"):
            content = (title+"春水初生，行人过桥。\n") * 2900
            ids.append(admin.call("/books?"+urlencode(dict(name=title+".txt")),"POST",content.encode())["id"])
        old = guest.base
        print("Downloading two books on the original address", flush=True)
        view(old,member,"download",True)
    enter_room(adb,origin(old),offline=True)
    view(old,member,"advance")
    adb = install_emulator_apk(args)
    # A fresh installation with identical account IDs and names must never receive this recovery.
    unrelated = root / "unrelated"
    unrelated.mkdir()
    with instance(unrelated,args.image) as (other,box):
        code = subprocess.check_output(["docker","exec",box,"reader-rs-server","setup-code"],text=True).strip()
        holder = Client(other.base,other.call("/auth/setup","POST",dict(admin_login,code=code))["token"])
        holder.call("/users","POST",member)
        view(other.base,member,"login",True)
        choose_source(old)
        screen(adb,"书房或账号与旧下载不一致")
        print("PASS independent database with the same account names and IDs refused",flush=True)

    moved = root / "new-host"
    shutil.copytree(source,moved)
    with instance(moved,args.image) as (guest,box):
        assert guest.base != old
        view(guest.base,admin_login,"login",True)
        choose_source(old)
        screen(adb,"书房或账号与旧下载不一致")
        tap_control(adb,"text","打开旧地址的离线书房")
        screen(adb,"书房或账号与旧下载不一致")
        enter_room(adb,origin(guest.base))
        view(guest.base,admin_login,"logout")
        view(guest.base,member,"login")
        user = Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        def put(i,offset,revision):
            return user.call("/books/"+ids[i]+"/progress","PUT",dict(page=0,offset=offset,revision=revision))["revision"]
        initial = [user.call("/books/"+id_)["revision"] for id_ in ids]
        rev = put(0,3,initial[0])
        keep = put(1,4,initial[1])
        choose_source(old)
        screen(adb,"2 本书的位置待同步")
        tap_control(adb,"text","过桥")
        screen(adb,"服务器记录也有变化")
        rev = put(0,5,rev)
        tap_control(adb,"text","采用手机位置")
        screen(adb,"位置已变化")
        assert user.call("/books/"+ids[0])["offset"] == 5
        tap_control(adb,"text","过桥")
        tap_control(adb,"text","采用手机位置")
        screen(adb,"1 本书的位置待同步")
        saved = user.call("/books/"+ids[0])
        assert saved["page"] == 1 and saved["revision"] == rev+1
        tap_control(adb,"text","归帆")
        tap_control(adb,"text","保留新书房位置")
        screen(adb,"0 本书的位置待同步")
        saved = user.call("/books/"+ids[1])
        assert (saved["page"],saved["offset"],saved["revision"]) == (0,4,keep)
        choose_source(old)
        screen(adb,"0 本书的位置待同步")
        tap_control(adb,"text","打开旧地址的离线书房")
        view(old,member,"read")
        print("PASS migrated server with fresh login, wrong account refused, concurrent edit retained and both position choices",flush=True)
    def reopen():
        select_source(old)
        tap_control(adb,"text","打开旧地址的离线书房")
        view(old,member,"read")
    verify_reassigned(old, reopen)


def verify_reassigned(old, open_download):
    # A new occupant at the old address must receive no request, even after a cold app restart.
    seen = []
    class OldAddress(BaseHTTPRequestHandler):
        def do_GET(self):
            seen.append(self.command)
            self.send_response(503)
            self.end_headers()
        do_POST = do_PUT = do_HEAD = do_OPTIONS = do_GET
        def log_message(self, *args):
            pass
    with ThreadingHTTPServer(("127.0.0.1",urlsplit(old).port),OldAddress) as former:
        thread = Thread(target=former.serve_forever,daemon=True)
        thread.start()
        try:
            open_download()
            assert not seen, seen
        finally:
            former.shutdown()
            thread.join()
    print("PASS cold restart with the new server offline, old content readable, zero HTTP requests to reassigned address",flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--serial", required=True)
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--old-apk", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        exercise(Path(directory), args)
