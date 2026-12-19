"""Exercise Android recovery of pending bookmarks with two isolated Windows host addresses."""
import argparse
from contextlib import closing
from copy import copy
from pathlib import Path
import secrets
import sqlite3
import tempfile
from urllib.parse import urlencode

from address_recovery import launcher, origin, screen
from android_comic_release import controls, wait_for
from android_session import enter_room, install_emulator_apk, run_webview, tap_control
from moved_annotations import tap_prefix
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, args):
    adb = install_emulator_apk(args)
    admin_login = dict(name="馆员", password=secrets.token_hex(16))
    login = dict(name="成员", password=secrets.token_hex(16))
    body = "渡𠮷晨光。" + "".join(q + "。" + "小舟泊在桥下。" * 7
                              for q in ["移除","重建","保留","已删","新书签","重试","校验","改页"])

    def auth(base, account, action, enter=True):
        run_webview(args, adb, base, account, "android_address_recovery.cjs", enter, (action,))

    def choose():
        launcher(adb)
        for label in ("换址后找回旧下载", "选择旧地址", origin(old), "核对待同步的书签"):
            tap_control(adb, "text", label)

    def saved(client):
        return {m["quote"].split("。")[0]: m["id"] for m in client.call("/me/bookmarks")["items"]}

    def save(q):
        return user.call(path + "/bookmarks","POST", dict(page=0, offset=text.index(q)))["id"]

    def delete(q):
        user.call("/me/bookmarks/" + str(originals[q]), "DELETE", status=204)

    with windows_host(root, args.host, setup=True) as (guest, code):
        old = guest.base
        admin = Client(old,guest.call("/auth/setup","POST",dict(admin_login,code=code))["token"])
        admin.call("/users","POST",login)
        user = Client(old,guest.call("/auth/login","POST",login)["token"])
        book = admin.call("/books?" + urlencode({"name":"渡口笔记.txt"}),"POST",body.encode())["id"]
        path = "/books/" + book
        text = user.call(path + "/pages/0")["text"]
        originals = {q:save(q) for q in ("移除","重建","保留","已删")}
        run_webview(args,adb,old,login,"android_moved_annotations.cjs",True,("download",))
    enter_room(adb, origin(old), offline=True)
    run_webview(args,adb,old,login,"android_moved_bookmarks.cjs",False,("edit",))
    print("PASS pending additions and removals while old host is down",flush=True)
    with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db, db:
        repeated = text[text.index("改页"):]
        revised = text[:text.index("改页")].replace("校验","变更") + "山前𠮷。" + repeated + "山后🌙。" + repeated
        db.execute("UPDATE pages SET body=? WHERE book=? AND number=0",(revised,book))
    with windows_host(root, args.host) as (guest,_):
        new = guest.base
        assert old != new
        user = Client(new,guest.call("/auth/login","POST",login)["token"])
        admin = Client(new,guest.call("/auth/login","POST",admin_login)["token"])
        delete("已删")
        confirmed = save("重试")
        auth(new,admin_login,"login")
        choose()
        screen(adb,"书房或账号与旧下载不一致")
        run_webview(args,adb,old,{},"android_moved_bookmark_storage.cjs",False)
        enter_room(adb,origin(new))
        auth(new,admin_login,"logout",False)
        auth(new,login,"login",False)
        print("PASS another account could not recover bookmarks",flush=True)
        if args.release:
            production = copy(args)
            production.apk = args.release
            adb = install_emulator_apk(production)
        choose()
        screen(adb,"待同步书签")

        def review(q):
            verb = "移除" if q in originals else "新增"
            tap_prefix(adb,verb + " · 渡口笔记 · " + q)

        def confirm(label):
            tap_control(adb,"text",label)
            screen(adb,"已处理。")

        review("重建")
        screen(adb,"移除书签")
        delete("重建")
        replacement = save("重建")
        assert replacement != originals["重建"]
        tap_control(adb,"text","移除书签")
        screen(adb,"书签已变化")
        assert saved(user)["重建"] == replacement
        review("重建")
        confirm("保留新书签")
        print("PASS concurrent replacement protected by anchor and ID",flush=True)
        for q,label in [("移除","移除书签"), ("保留","保留书签"), ("已删","确认已移除"),
                        ("新书签","添加书签"), ("重试","确认已同步")]:
            review(q)
            confirm(label)
        review("校验")
        screen(adb,"旧书签仍保存在手机")
        tap_control(adb,"text","查找原文")
        screen(adb,"没有匹配")
        adb("shell","input","keyevent","KEYCODE_BACK")
        review("改页")
        tap_control(adb,"text","查找原文")
        # UIAutomator escapes supplementary characters as numeric XML entities.
        def both_contexts():
            choices = [node.get("text","") for node in controls(adb)
                       if node.get("text","").startswith("第 1 页 · 字符 ")]
            return len(choices)==2 and "山前𠮷。" in choices[0] and "山后🌙。" in choices[1]
        wait_for(both_contexts, "two distinct bookmark matches")
        offset = revised.rindex("改页")
        tap_prefix(adb,"第 1 页 · 字符 " + str(offset))
        screen(adb,"选定原文")
        confirm("添加到新位置")
        placed = next(m for m in user.call("/me/bookmarks")["items"] if m["quote"].startswith("改页"))
        assert placed["offset"] == offset and placed["quote"] == repeated[:40]
        print("PASS selected second exact match by context after a page change",flush=True)
        ids = saved(user)
        assert ids == {"保留": originals["保留"], "新书签":ids["新书签"], "重试":confirmed, "重建":replacement, "改页":placed["id"]}
        assert not saved(admin)
        print("PASS add, remove, keep, retry, changed quote retained and account isolation",flush=True)
    if args.release:
        adb = install_emulator_apk(args)
    # Both servers are now unavailable. Open the previously verified old origin,
    # not the launcher's default shelf (which belongs to the new address).
    launcher(adb)
    for label in ("换址后找回旧下载", "选择旧地址", origin(old), "打开旧地址的离线书房"):
        tap_control(adb, "text", label)
    run_webview(args,adb,old,dict(ids=ids),"android_moved_bookmarks.cjs",False,("check",))
    print("PASS old offline shelf retains only the unresolved edit and four confirmed marks")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host",type=Path,required=True)
    parser.add_argument("--apk",type=Path,required=True,help="Debug build for offline fixtures")
    parser.add_argument("--release",type=Path,help="Test recovery with a matching signed release")
    parser.add_argument("--serial",required=True)
    parser.add_argument("--adb",default="adb")
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp),parser.parse_args())
