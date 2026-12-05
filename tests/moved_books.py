"""Resume offline book jobs on a migrated library with a different Android origin."""
import argparse
from contextlib import closing
from copy import copy
from pathlib import Path
import json
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
from urllib.parse import urlencode, urlsplit

from address_recovery import launcher, origin, screen
from android_session import enter_room, install_emulator_apk, run_webview, tap_control
from book_replacements import comic
from moved_annotations import tap_prefix
from moved_downloads import endpoint, Traffic
from notebook import Client, instance
from publication_navigation import sample


class BookTraffic(Traffic):
    def __init__(self, old=False):
        super().__init__()
        self.old=old
        self.txt=None
        self.resources=[]
        self.batches=[]
        self.representation=0
        self.cut_txt=not old
        self.cut_comic=not old

    def interrupt(self,method,path,headers,body):
        route=urlsplit(path).path
        if route.endswith("/offline/pages"):
            nums=json.loads(body)["pages"]
            if self.txt and self.txt in route and nums[0]>=66 and (self.old or self.cut_txt):
                self.cut_txt=False
                return True
        if "/edition/" in route:
            name=route.rsplit("/",1)[-1]
            self.resources.append((method,"edition",name))
            if self.old and method=="GET":
                self.representation+=1
                return self.representation>1
        if "/comic/" in route:
            n=int(route.rsplit("/",1)[1])
            self.resources.append((method,"comic",n))
            if method=="GET" and n>=1 and (self.old or self.cut_comic):
                self.cut_comic=False
                return True
        if route.endswith("/content") and method=="GET":
            at=int(headers["Range"].split("=")[1].split("-")[0])
            self.resources.append((method,"pdf",at))
            return self.old and at>=262144
        return False

    def page_batch(self,body,payload):
        request=json.loads(body)
        self.batches.append((request,[p["page"] for p in json.loads(payload)["pages"] if "text" in p]))


def pdf_sample():
    doc=bytearray(b"%PDF-1.4\n")
    content=b"BT /F1 18 Tf 60 700 Td (Harbor daylight) Tj ET"
    objects=[b"<< /Type /Catalog /Pages 2 0 R >>",b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length %d >>\nstream\n"%len(content)+content+b"\nendstream"]
    offsets=[]
    for i,obj in enumerate(objects,1):
        offsets.append(len(doc));doc.extend(b"%d 0 obj\n"%i+obj+b"\nendobj\n")
    doc.extend((b"%"+b"x"*500+b"\n")*1400)
    at=len(doc)
    doc.extend(b"xref\n0 6\n0000000000 65535 f \n")
    for offset in offsets: doc.extend(b"%010d 00000 n \n"%offset)
    doc.extend(b"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n"%at)
    return bytes(doc)


def exercise(root,args):
    prev=copy(args)
    prev.apk=args.old_apk
    adb=install_emulator_apk(prev)
    admin=dict(name="馆员",password=secrets.token_urlsafe(20))
    member=dict(name="成员",password=secrets.token_urlsafe(20))
    original=root/"old"
    original.mkdir()
    archive=root/"画册.cbz"
    comic(archive,[0,128,255])
    name,epub=sample()
    fixtures={"txt":("潮声.txt",("湖面亮起了一盏船灯。"*60+"\n").encode()*120),
              "epub":(name+".epub",epub),"cbz":("渡船漫画.cbz",archive.read_bytes()),"pdf":("港口原件.pdf",pdf_sample())}
    ids={}
    titles={}
    def web(base,action,kind="",enter=False,login=None,script="android_moved_books.cjs"):
        creds=dict(member if login is None else login,ids=ids)
        return run_webview(args,adb,base,creds,script,enter,(action,kind))

    def select(old):
        launcher(adb)
        tap_control(adb,"text","换址后找回旧下载")
        tap_control(adb,"text","选择旧地址")
        tap_control(adb,"text",origin(old))
        tap_control(adb,"text","接续未完成的电子书下载")

    traffic=BookTraffic(True)
    with instance(original,args.old_image) as (guest,box),endpoint(guest.base,traffic) as old:
        code=subprocess.check_output(["docker","exec",box,"reader-rs-server","setup-code"],text=True).strip()
        manager=Client(guest.base,guest.call("/auth/setup","POST",dict(admin,code=code))["token"])
        manager.call("/users","POST",member)
        for fmt,(name,data) in fixtures.items():
            ids[fmt]=manager.call("/books?"+urlencode(dict(name=name)),"POST",data)["id"]
            titles[fmt]=manager.call("/books/"+ids[fmt])["title"]
        traffic.txt=ids["txt"]
        web(old,"partial",enter=True)
    print("PASS legacy app interrupted TXT range, EPUB publication, comic images and original PDF",flush=True)
    adb=install_emulator_apk(args)
    moved=root/"moved"
    shutil.copytree(original,moved)
    with closing(sqlite3.connect(moved/"data"/"reader.sqlite3")) as db, db:
        db.execute("UPDATE pages SET body='搬迁后重排的第三页。' WHERE book=? AND number=2",(ids["txt"],))
    reassigned=Traffic()
    live=BookTraffic()
    live.txt=ids['txt']
    with endpoint(None,reassigned,urlsplit(old).port),instance(moved,args.image) as (guest,_),endpoint(guest.base,live) as new:
        web(new,"login",enter=True,login=admin,script="android_address_recovery.cjs")
        select(old)
        screen(adb,"书房或账号与旧下载不一致")
        enter_room(adb,origin(new))
        web(new,"logout",login=admin,script="android_address_recovery.cjs")
        web(new,"login",script="android_address_recovery.cjs")
        for fmt,title in titles.items():
            select(old)
            tap_prefix(adb,title+" · 已存正文")
            tap_control(adb,"text","接到新地址")
            if fmt=="txt":
                web(new,"paused",fmt)
                with closing(sqlite3.connect(moved/"data"/"reader.sqlite3")) as db, db:
                    assert db.execute("UPDATE pages SET body='搬迁后重排的第三页，再次校正。' WHERE book=? AND number=2",(ids[fmt],)).rowcount==1
                enter_room(adb,origin(new),offline=True)
                web(new,"resume",fmt)
            if fmt=="cbz":
                web(new,"damaged",fmt)
                select(old)
                tap_prefix(adb,title+" · 已存正文")
                tap_control(adb,"text","接到新地址")
            web(new,"done",fmt)
            print("PASS published moved "+fmt,flush=True)
        first=[(r,v) for r,v in live.batches if r["pages"]==list(range(2,66))]
        assert len(first)==2 and all(len(r["known"])==64 and v==[2] for r,v in first),first
        assert any(r["pages"]==list(range(66,82)) and len(v)==16 for r,v in live.batches)
        original_file=next(n for m,k,n in traffic.resources if m=="GET" and k=="edition")
        for tag,unit in [("edition",original_file),("comic",0)]:
            assert ("HEAD",tag,unit) in live.resources and ("GET",tag,unit) not in live.resources,live.resources
        assert ("GET","pdf",0) not in live.resources and ("GET","pdf",262144) in live.resources
        assert reassigned.calls==0
    for fmt in titles:
        enter_room(adb,origin(new),offline=True)
        web(new,"read",fmt)
    print("PASS both attempts resent only one changed page of 64; damaged destination comic repaired; EPUB and comic validated by HEAD; PDF original resumed at 256 KiB; cold offline reading of all four formats; zero requests to the former address",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--apk",type=Path,required=True)
    parser.add_argument("--old-apk",type=Path,required=True)
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--serial",required=True)
    with tempfile.TemporaryDirectory(prefix="family-moved-books-") as tmp:
        exercise(Path(tmp),parser.parse_args())
