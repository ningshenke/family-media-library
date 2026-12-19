"""Restore real v1 exports in a disposable two-account library and check both sides of a conflict."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import deepcopy
import json
from pathlib import Path
import secrets
import sqlite3
import tempfile
import time
from urllib.parse import urlencode
from xml.etree import ElementTree

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, instance
from openlist import docker

RESTORE="/me/notebook/restore/"
EXPORT="/me/notebook/export"
FILENAME="FamilyNotesFixture.json"


def preview(client, archive):
    return client.call(RESTORE+"preview","POST",archive)["items"]


def choice(rows, index, replace=False):
    return dict(index=index,expected=rows[index]["expected"],replace=replace)


def apply(client, archive, choices, status=200):
    return client.call(RESTORE+"apply","POST",dict(archive=archive,choices=choices),status)


def pick_file(adb):
    """Use the Android document provider from the actual WebView file input."""
    drawer=False
    deadline=time.monotonic()+90
    while time.monotonic()<deadline:
        xml=adb("exec-out","uiautomator","dump","/dev/tty")
        start,end=xml.find("<hierarchy"),xml.rfind("</hierarchy>")
        if start<0 or end<0:
            time.sleep(.3)
            continue
        nodes=list(ElementTree.fromstring(xml[start:end+12]).iter("node"))
        documents=[n for n in nodes if "documentsui" in n.get("package","").lower()]
        if not documents:
            time.sleep(.25)
            continue
        picked=next((n for n in documents if n.get("text")==FILENAME),None)
        target=picked
        if target is None:
            target=next((n for n in documents if n.get("text","").lower() in ("downloads","下载") and
                         ("root" in n.get("resource-id","") or
                          (drawer and n.get("resource-id")=="android:id/title"))),None)
        if target is None and not drawer:
            target=next((n for n in documents if any(x in n.get("content-desc","").lower()
                for x in ("show roots","navigation drawer","显示根目录","打开导航"))),None)
            if target is not None: drawer=True
        if target is not None:
            import re
            x,y,r,b=map(int,re.findall(r"\d+",target.get("bounds")))
            adb("shell","input","tap",str((x+r)//2),str((y+b)//2))
            if picked is not None:return
        time.sleep(.3)
    raise RuntimeError("The synthetic export was not selected in the Android document provider")


def exercise(root,args):
    book_name="渡口"
    owner=dict(name="馆员",password=secrets.token_urlsafe(20))
    member=dict(name="家人",password=secrets.token_urlsafe(20))
    room=root/"room"
    room.mkdir()
    with instance(room,args.old_image) as (guest,box):
        code=docker("exec",box,"reader-rs-server","setup-code").decode().strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",owner|dict(code=code))["token"])
        admin.call("/users","POST",member)
        reader=Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        book=admin.call("/books?"+urlencode({"name":book_name+".txt"}),"POST","晨𠮷初渡，舟行不息。".encode())["id"]
        private=admin.call("/books?"+urlencode({"name":"私藏.txt"}),"POST","另一本书。".encode())["id"]
        target="/books/"+book
        note={"page":0,"offset":1,"endOffset":3,"quote":"𠮷初","color":"amber","note":"江岸初读","tags":["渡口"]}
        n=admin.call(target+"/annotations","POST",note)["id"]
        mark=admin.call(target+"/bookmarks","POST",{"page":0,"offset":3})["id"]
        admin.call(target+"/review","PUT",{"revision":0,"body":"河上风景"})
        archive=admin.call(EXPORT)
        legacy=admin.call("/me/annotations/export")
        assert "books" not in legacy and len(legacy["items"])==1
        (root/FILENAME).write_text(json.dumps(archive,ensure_ascii=False),"utf-8-sig")
        admin.call("/me/annotations/"+str(n),"PUT",{"revision":1,"color":"green","note":"设备上的笔记","tags":[]})
        admin.call("/me/bookmarks/"+str(mark),"DELETE",status=204)
        admin.call(target+"/review","PUT",{"revision":1,"body":"设备上的书评"})
    # Stage an OPDS private acquisition in this fixture; compare its preview with an absent book.
    with closing(sqlite3.connect(room/"data"/"reader.sqlite3")) as db:
        source,=db.execute("SELECT path FROM locations WHERE book=?",[private]).fetchone()
        rel=".reader-acquired/"+private+".txt"
        new=room/"books"/rel
        new.parent.mkdir(exist_ok=True)
        (room/"books"/source).rename(new)
        db.execute("UPDATE locations SET path=? WHERE book=?",[rel,private])
        db.execute("INSERT INTO opds_owners SELECT ?,id FROM users WHERE name=?",[private,owner["name"]])
        db.commit()
    with instance(room,args.image) as (guest,_):
        admin.base=reader.base=guest.base
        device=Client(guest.base,guest.call("/auth/login","POST",owner)["token"])
        guest.call(RESTORE+"preview","POST",archive,401)
        for key,bad in (("format","other"),("version",2),("endExclusive",False),("offsetUnit","utf-16")):
            reader.call(RESTORE+"preview","POST",archive|{key:bad},400)
        statuses=lambda rows:[r["status"] for r in rows]
        assert statuses(preview(reader,archive))==["new","new","new"]
        admin.call(target+"/metadata","PATCH",dict(revision=0,changes=dict(title="河口再读")))
        rows=preview(admin,archive)
        assert all(r["title"]=="河口再读" for r in rows)
        assert statuses(rows)==["conflict","new","conflict"]
        assert rows[0]["current"]["note"]=="设备上的笔记" and rows[2]["current"]["body"]=="设备上的书评"
        apply(admin,archive,[choice(rows,0)],409)
        apply(reader,archive,[choice(rows,1)],409)
        device.call(target+"/review","PUT",{"revision":2,"body":"同时修改的书评"})
        apply(admin,archive,[choice(rows,1),choice(rows,2,True)],409)
        assert not admin.call(EXPORT)["bookmarks"]
        other=deepcopy(legacy);raw=other["items"][0]
        other["items"]=[raw|dict(book=private),raw|dict(book="absent"),raw|dict(offset=0,endOffset=2),
            raw|dict(color="bad"),raw|dict(page=50),raw|dict(tags=[" "])]
        invalid=preview(reader,other)
        assert statuses(invalid)==["unavailable","unavailable","changed","invalid","changed","invalid"]
        assert invalid[0]==invalid[1] and "current" not in invalid[0]
        # Annotations-only exports predate the notebook. Ignore IDs and use Unicode anchors.
        old=deepcopy(legacy);old["items"][0]["id"]=98765
        first=preview(reader,old)
        assert apply(reader,old,[choice(first,0)])["saved"]==1
        assert apply(reader,old,[choice(first,0)])=={"saved":0,"unchanged":1}
        restored=reader.call(EXPORT)["items"][0]
        assert restored["id"]!=98765 and restored["quote"]=="𠮷初" and restored["createdAt"]==raw["createdAt"]
        reader.call("/me/annotations/"+str(restored["id"])+"?revision=1","DELETE",status=204)
        highlight=deepcopy(legacy)
        highlight["items"][0].update(note="",color="blue",tags=[" 夜读 ","夜读"])
        highlighted=preview(reader,highlight)
        assert apply(reader,highlight,[choice(highlighted,0)])["saved"]==1
        imported=reader.call(EXPORT)["items"][0]
        assert imported["kind"]=="highlight" and imported["tags"]==["夜读"]
        assert preview(reader,highlight)[0]["status"]=="same"
        reader.call("/me/annotations/"+str(imported["id"])+"?revision=1","DELETE",status=204)
        if args.browser:
            with browser_session(guest.base,root,owner["password"]) as ui:
                assert "selectedRestore" in ui(Path(__file__).with_name("notebook_restore_browser.cjs"))
        else:
            rows=preview(admin,archive)
            apply(admin,archive,[choice(rows,0,True),choice(rows,1)])
        seen=device.call(EXPORT)
        assert seen["items"][0]["note"]=="江岸初读" and seen["items"][0]["revision"]==3
        assert seen["bookmarks"][0]["quote"]=="渡，舟行不息。" and seen["books"][0]["review"]["body"]=="同时修改的书评"
        # A cleared review retains its revision. Bringing it back requires an explicit replacement.
        device.call(target+"/review","PUT",{"revision":3,"body":""})
        rows=preview(admin,archive)
        assert rows[2]["status"]=="conflict" and rows[2]["current"]["body"]==""
        apply(admin,archive,[choice(rows,2,True)])
        if args.serial:
            adb=install_emulator_apk(args)
            remote="/sdcard/Download/"+FILENAME
            adb("push",str(root/FILENAME),remote)
            adb("shell","am","broadcast","-a","android.intent.action.MEDIA_SCANNER_SCAN_FILE","-d","file://"+remote)
            try:
                with ThreadPoolExecutor(max_workers=1) as pool:
                    picker=pool.submit(pick_file,adb)
                    run_webview(args,adb,guest.base,member,"android_notebook_restore.cjs")
                    picker.result()
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
        else:
            rows=preview(reader,archive)
            apply(reader,archive,[choice(rows,2)])
        restored=reader.call(EXPORT)
        assert restored["books"][0]["review"]["body"]=="河上风景" and not restored["items"] and not restored["bookmarks"]
        print("PASS v1 exports, exact Unicode anchors, restricted and missing books, races, atomic selection and idempotency",flush=True)
        print("PASS selected note and bookmark from desktop, selective review from second account",flush=True)
    for image in [args.old_image,args.image]:
        with instance(room,image) as (guest,_):
            admin.base=reader.base=guest.base
            restored=admin.call(EXPORT)
            assert restored["items"][0]["note"]=="江岸初读" and restored["bookmarks"][0]["offset"]==3
            assert reader.call(target+"/review")["body"]=="河上风景"
    print("PASS original image and re-upgrade read the recovered records after restart",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True);parser.add_argument("--old-image",required=True)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial");parser.add_argument("--adb",default="adb");parser.add_argument("--apk",type=Path)
    args=parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder),args)
