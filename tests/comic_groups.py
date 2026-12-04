"""Directory originals are exercised only in a disposable library of generated pictures."""
import argparse
from contextlib import closing
import hashlib
from pathlib import Path
import secrets
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
from urllib.request import Request
from zipfile import ZipFile
import zlib

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, HTTP, instance
from originals import files, job, modify

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_84 import rollback


def picture(shade):
    def chunk(name, data):
        return struct.pack(">I",len(data))+name+data+struct.pack(">I",zlib.crc32(name+data))
    header=struct.pack(">IIBBBBB",1,1,8,0,0,0,0)
    return bytes.fromhex("89504e470d0a1a0a")+chunk(b"IHDR",header)+chunk(b"IDAT",zlib.compress(bytes([0,shade])))+chunk(b"IEND",b"")


def pictures(user, book):
    total=user.call("/books/"+book)["pages"]
    result=[]
    for page in range(total):
        req=Request(user.base+"/api/v1/books/"+book+"/comic/"+str(page),headers={"Authorization":"Bearer "+user.token})
        with HTTP.open(req,timeout=15) as response:
            data=response.read()
            assert response.headers["x-reader-sha256"]==hashlib.sha256(data).hexdigest()
            result.append(data)
    return result


def exercise(root,args):
    library=root/"books"
    original="甲/潮汐"
    moved="乙/潮汐"
    target=library/moved
    source=library/original
    for name in ("卷一","卷二","附录"):(source/name).mkdir(parents=True)
    expected=[picture(n) for n in (10,20,30)]
    (source/"卷一/01.png").write_bytes(expected[0])
    (source/"卷一/02.png").write_bytes(expected[1])
    archive="卷二/图卷.cbz"
    with ZipFile(source/archive,"w") as z:
        z.writestr("01.png",expected[2])
        z.writestr("02.png",picture(90))
    raw=(source/archive).read_bytes()
    note=source/"卷一/附注.nfo"; note.write_bytes(b"sidecar")
    other_book=source/"附录/独立书籍.txt";other_book.write_text("独立入库的文字。",encoding="utf8")
    flat=library/"单独/画页"
    neighbor=library/"乙/另一册"
    for d,shade in ((flat,50),(neighbor,70)):
        d.mkdir(parents=True)
        for n in (1,2):(d/f"{n}.png").write_bytes(picture(shade+n))
    (library/"临时").mkdir()
    login=dict(name="馆员",password=secrets.token_urlsafe(22))
    family=dict(name="家人",password=secrets.token_urlsafe(22))
    with instance(root,args.old_image) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",family)
        reader=Client(guest.base,guest.call("/auth/login","POST",family)["token"])
        admin.call("/books/scan","POST")
        catalog=files(admin,"books")
        book=catalog[original]["id"];sub=catalog[original+"/"+archive]["id"]
        flat_id=catalog["单独/画页"]["id"]; neighbor_id=catalog["乙/另一册"]["id"]
        assert pictures(reader,book)==expected
        reader.call("/books/"+book+"/shelf","PUT",dict(on=True),204)
        reader.call("/books/"+book+"/progress","PUT",dict(page=2,offset=0,revision=0))
        reader.call("/books/"+book+"/bookmarks","POST",dict(page=1,offset=0))
        bookmark=reader.call("/me/bookmarks?book="+book)
    def visible():
        assert pictures(reader,book)==expected and pictures(reader,sub)==[expected[2],picture(90)]
        assert any(b["id"]==book and b["onShelf"] for b in reader.call("/books"))
        detail=reader.call("/books/"+book)
        assert (detail["page"],detail["offset"])==(2,0) and reader.call("/me/bookmarks?book="+book)==bookmark
    def leftovers():
        assert note.read_bytes()==b"sidecar" and other_book.is_file()
    def group(path):return files(admin,"books")[path]
    with instance(root,args.image) as (guest,_):
        admin.base=reader.base=guest.base
        f=group(original)
        assert f["group"] and f["memberCount"] == 3 and not f["reason"]
        modify(reader,"books",f,"trash",status=403)
        modify(admin,"books",group(original+"/"+archive),"trash",status=409)
        modify(admin,"books",f,"move",original+"/卷一",400)
        target.mkdir();(target/"我的.txt").write_bytes(b"keep")
        modify(admin,"books",f,"move","乙",409)
        target.rename(library/"乙/已有目录")
        modify(admin,"books",f,"move","乙")
        assert (target/archive).read_bytes()==raw and not (source/archive).exists()
        assert group(moved+"/"+archive)["id"]==sub
        visible();leftovers()
        modify(admin,"books",group("单独/画页"),"move","乙")
        admin.call("/books/scan","POST")
        assert group("乙/画页")["id"]==flat_id and group("乙/另一册")["id"]==neighbor_id
        assert not flat.exists()
        visible()
        ticket=modify(admin,"books",group(moved),"trash")["id"]
        stash=library/".family-trash"/ticket
        assert (stash/archive).read_bytes()==raw and not target.exists()
        assert moved not in files(admin,"books")
        extra=stash/"意外文件.nfo";extra.write_bytes(b"added externally")
        job(admin,ticket,"purge",status=409)
        assert extra.read_bytes()==b"added externally" and (stash/archive).read_bytes()==raw
        job(admin,ticket,"cancel")
        extra.rename(library/"待核对.nfo")
        with ZipFile(stash/archive,"a") as z:z.writestr("03.png",picture(91))
        job(admin,ticket,"purge",status=409)
        assert (stash/"卷一/01.png").is_file()
        job(admin,ticket,"cancel");(stash/archive).write_bytes(raw)
        job(admin,ticket,"restore","甲")
        visible();leftovers()
        ticket=modify(admin,"books",group(original),"trash")["id"]
        stash=library/".family-trash"/ticket
    # Simulate a stopped process after just one verified target file was staged.
    (source/(".family-group-"+ticket)).write_bytes(b"")
    (source/"卷一/01.png").write_bytes(expected[0])
    with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db:
        db.execute("UPDATE comic_group_jobs SET source=?,target=original,state='pending',operation='restore' WHERE id=?",
                   (".family-trash/"+ticket,ticket));db.commit()
    with instance(root,args.image) as (guest,_):
        reader.base=admin.base=guest.base
        assert (stash/archive).read_bytes()==raw and not (source/archive).exists()
        admin.call("/books/scan","POST")
        assert original not in files(admin,"books")
        job(admin,ticket,"retry");visible();leftovers()
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as run:
                run(Path(__file__).with_name("comic_groups_browser.cjs"))
            visible();leftovers();print("PASS browser moved, recycled, restored and rendered the group",flush=True)
        if args.apk:
            adb=install_emulator_apk(args)
            try:run_webview(args,adb,guest.base,login,scenario="android_comic_groups.cjs")
            finally:adb("shell","am","force-stop","dev.readerrs.app")
            visible();leftovers();print("PASS installed Android client moved the group both ways and rendered the original",flush=True)
        small=modify(admin,"books",group("乙/画页"),"trash")["id"]
        job(admin,small,"purge")
        assert not (library/".family-trash"/small).exists() and group("乙/另一册")["id"]==neighbor_id
        # A second physical copy must remain readable after purging just this group.
        duplicate=library/"丙/副本"
        for rel in ("卷一/01.png","卷一/02.png",archive):
            (duplicate/rel).parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(source/rel,duplicate/rel)
        admin.call("/books/scan","POST")
        assert group("丙/副本")["id"]==book
        ticket=modify(admin,"books",group(original),"trash")["id"]
        stash=library/".family-trash"/ticket
    # Restart after a confirmed purge committed and removed only its first member.
    (stash/"卷一/01.png").rename(root/"first-purged-page.png")
    with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db:
        db.execute("UPDATE comic_group_jobs SET source=?,target='',state='pending',operation='purge',published=1 WHERE id=?",
                   (".family-trash/"+ticket,ticket))
        db.commit()
    try:
        rollback(root/"data"/"reader.sqlite3",root/"blocked-rollback")
    except ValueError as error:
        assert "pending directory comic" in str(error)
    else:
        raise AssertionError("Downgrade allowed with a pending purge")
    with instance(root,args.image) as (guest,_):
        reader.base=admin.base=guest.base
        assert (stash/archive).read_bytes()==raw and (stash/"卷一/02.png").read_bytes()==expected[1]
        job(admin,ticket,"cancel",status=409)
        job(admin,ticket,"retry")
        assert not stash.exists()
        assert (duplicate/archive).read_bytes()==raw and not (source/archive).exists()
        visible();leftovers()
    # A snapshot opened by the previous service preserves the directory comic housekeeping tables.
    prior=root/"old"
    prior.mkdir()
    rollback(root/"data"/"reader.sqlite3",prior/"data")
    shutil.copytree(library,prior/"books")
    with instance(prior,args.old_image) as (guest,_):
        reader.base=guest.base;assert pictures(reader,book)==expected
    with instance(prior,args.image) as (guest,_):
        reader.base=admin.base=guest.base;admin.call("/books/scan","POST");visible()
    print("PASS grouped images, embedded CBZ, independent books, multi-volume relocations, interrupted transfer, purge boundary, duplicate, rollback and reading records",flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--old-image",required=True);p.add_argument("--image",required=True)
    p.add_argument("--browser",action="store_true");p.add_argument("--apk",type=Path);p.add_argument("--adb",default="adb");p.add_argument("--serial")
    with tempfile.TemporaryDirectory(prefix="family-comic-") as directory:exercise(Path(directory),p.parse_args())
