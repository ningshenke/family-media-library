"""Restore offline annotation edits across a host move on a dedicated Android emulator."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import copy
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
import time
from urllib.parse import urlencode
from xml.etree import ElementTree

from address_recovery import launcher, origin, screen
from android_session import enter_room, install_emulator_apk, run_webview, tap_control
from notebook import Client, instance


def tap_prefix(adb, prefix):
    for _ in range(15):
        dump = adb("exec-out","uiautomator","dump","/dev/tty")
        start, end = dump.find("<hierarchy"), dump.rfind("</hierarchy>")
        if start >= 0 and end >= 0:
            for node in ElementTree.fromstring(dump[start:end+12]).iter("node"):
                if node.get("text","").startswith(prefix):
                    x, y, right, bottom = map(int,re.findall(r"\d+",node.get("bounds")))
                    adb("shell","input","tap",str((x+right)//2),str((y+bottom)//2))
                    return
        time.sleep(.2)
    raise AssertionError("No visible choice for "+prefix)


def exercise(root, args):
    previous = copy(args)
    previous.apk = args.old_apk or args.apk
    adb = install_emulator_apk(previous)
    admin_login = dict(name="馆员",password=secrets.token_urlsafe(20))
    member = dict(name="成员",password=secrets.token_urlsafe(20))
    source = root/"source"
    source.mkdir()
    body = "渡𠮷晨光，篱外花，河上舟，石桥头，飞燕归。斜阳映归舟，晚灯照归舟。"
    def view(base, action, enter=False):
        run_webview(args,adb,base,member,"android_moved_annotations.cjs",enter,(action,))

    moved = root/"moved"
    moved.mkdir()
    with instance(source,args.image) as (guest,box):
        code = subprocess.check_output(["docker","exec",box,"reader-rs-server","setup-code"],text=True).strip()
        admin = Client(guest.base,guest.call("/auth/setup","POST",dict(admin_login,code=code))["token"])
        admin.call("/users","POST",member)
        user = Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        book = admin.call("/books?"+urlencode(dict(name="渡口笔记.txt")),"POST",body.encode())["id"]
        path = "/books/"+book+"/annotations"
        text = user.call("/books/"+book+"/pages/0")["text"]
        def note(quote, message):
            offset = text.index(quote)
            return dict(page=0,offset=offset,endOffset=offset+len(quote),quote=quote,note=message,color="amber",tags=[])
        originals = {q:user.call(path,"POST",note(q,"原注"+q)) for q in ("篱外花","河上舟","石桥头","飞燕归")}
        # Both instances share this snapshot. The two different notes later created on each
        # branch legitimately receive the same numeric ID.
        shutil.copytree(source/"books", moved/"books")
        (moved/"data").mkdir()
        with closing(sqlite3.connect((source/"data"/"reader.sqlite3").as_uri()+"?mode=ro", uri=True)) as live, \
             closing(sqlite3.connect(moved/"data"/"reader.sqlite3")) as snapshot:
            live.backup(snapshot)
        old_only = user.call(path,"POST",note("晚灯照","旧编号的另一条摘录"))
        old = guest.base
        view(old,"download",True)
    print("Downloaded the book and originals; old server stopped",flush=True)
    enter_room(adb,origin(old),offline=True)
    def confirmations():
        for _ in range(2):
            tap_control(adb,"resource-id","android:id/button1")
    with ThreadPoolExecutor(max_workers=1) as pool:
        confirmed = pool.submit(confirmations)
        view(old,"edit")
        confirmed.result()
    adb = install_emulator_apk(args)
    # Synthetic layout change with two matching excerpts in different contexts.
    revised = text.replace("斜阳映","长堤上，斜阳映")
    with closing(sqlite3.connect(moved/"data"/"reader.sqlite3")) as db, db:
        db.execute("UPDATE pages SET body=? WHERE book=? AND number=0",(revised,book))
    with instance(moved,args.image) as (guest,_):
        user = Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        admin = Client(guest.base,guest.call("/auth/login","POST",admin_login)["token"])
        def change(q, msg, rev):
            return user.call("/me/annotations/"+str(originals[q]["id"]),"PUT",
                dict(color="pink",note=msg,tags=["另一端"],revision=rev))["revision"]
        forked = user.call(path,"POST",note("渡𠮷晨光","新址同编号的批注"))
        assert forked["id"] == old_only["id"]
        changed = change("篱外花","服务器初稿",1)
        change("河上舟","新的河岸批注",1)
        user.call("/me/annotations/"+str(originals["飞燕归"]["id"])+"?revision=1","DELETE",status=204)
        replacement = user.call(path,"POST",note("飞燕归","重新建立的批注"))
        assert replacement["id"] != originals["飞燕归"]["id"]
        def records(client):
            return {n["quote"]:n for n in client.call("/me/annotations/export")["items"]}
        def choose(q):
            tap_control(adb,"text","渡口笔记 · 第 1 页 · "+q)
        def apply(button):
            tap_control(adb,"text",button)
            screen(adb,"已处理。")
        view(guest.base,"login",True)
        launcher(adb)
        tap_control(adb,"text","换址后找回旧下载")
        tap_control(adb,"text","选择旧地址")
        tap_control(adb,"text",origin(old))
        tap_control(adb,"text","核对待同步的批注")
        choose("篱外花")
        screen(adb,"服务器初稿")
        change("篱外花","确认期间的新写入",changed)
        tap_control(adb,"text","采用手机批注")
        screen(adb,"批注已变化")
        assert records(user)["篱外花"]["note"] == "确认期间的新写入"
        choose("篱外花")
        apply("采用手机批注")
        choose("渡𠮷晨光")
        apply("采用手机批注")
        choose("河上舟")
        apply("保留新书房批注")
        choose("石桥头")
        apply("删除新书房批注")
        choose("飞燕归")
        screen(adb,"原删除操作只适用于旧记录")
        apply("保留新书房批注")
        print("PASS additions, edits, delete, preservation of a concurrent edit and a recreated annotation",flush=True)
        choose("归舟")
        tap_control(adb,"text","在原书中重找摘录")
        offset = revised.rindex("归舟")
        tap_prefix(adb,"第 1 页 · 字符 "+str(offset)+"\n")
        screen(adb,"新位置")
        apply("采用手机批注")
        screen(adb,"没有待同步的批注")
        rows = records(user)
        assert set(rows)=={"渡𠮷晨光","篱外花","河上舟","飞燕归","归舟"}
        for q in ("渡𠮷晨光","篱外花","归舟"):
            row = rows[q]
            assert (row["note"],row["color"],row["tags"],row["anchor"]) == ("手机"+q,"blue",["旅行","渡口"],"matched")
        assert rows["归舟"]["offset"] == offset and rows["归舟"]["endOffset"] == offset+2
        assert rows["河上舟"]["note"]=="新的河岸批注" and rows["飞燕归"]["id"]==replacement["id"]
        assert records(admin) == {}
        launcher(adb)
        tap_control(adb,"text","换址后找回旧下载")
        tap_control(adb,"text","选择旧地址")
        tap_control(adb,"text",origin(old))
        tap_control(adb,"text","核对待同步的批注")
        screen(adb,"没有待同步的批注")
        run_webview(args,adb,old,{},"android_moved_note_storage.cjs",False)
        tap_control(adb,"text","打开旧地址的离线书房")
        view(old,"check")
        print("PASS exact Unicode anchors, explicit second match, remote account isolation, retained local drafts after restart",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--serial",required=True)
    parser.add_argument("--apk",required=True,type=Path)
    parser.add_argument("--old-apk",type=Path)
    args=parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        exercise(Path(directory),args)
