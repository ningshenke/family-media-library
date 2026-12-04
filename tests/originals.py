"""Verify exact on-disk originals and their personal records in isolated media libraries."""
import argparse
from contextlib import closing
import hashlib
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.request import Request

from audio_uploads import sample
from browser_session import browser_session
from android_session import install_emulator_apk,run_webview
from notebook import Client, HTTP, instance

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_71 import rollback


def files(user,kind):
    return {f["path"]:f for f in user.call("/originals/"+kind)["files"]}


def modify(user,kind,f,op,folder=None,status=200):
    return user.call("/originals/"+kind,"POST",dict(path=f["path"],id=f["id"],operation=op,directory=folder),status)


def job(user,id_,op,folder=None,status=200):
    return user.call("/original-jobs/"+id_,"POST",dict(operation=op,directory=folder),status)


def scan_video(admin):
    admin.call("/videos/scan","POST",status=202)
    for _ in range(100):
        state=admin.call("/videos/scan")
        if state["phase"]=="complete":return
        time.sleep(.1)
    raise AssertionError(state)


def play_bytes(user,path,data):
    with HTTP.open(Request(user.base+path,headers={"Range":"bytes=0-31"})) as resp:
        assert resp.status==206 and resp.read()==data[:32]


def exercise(args,base):
    root=base/"initial"
    root.mkdir()
    login=dict(name="馆员",password=secrets.token_urlsafe(24))
    member=dict(name="读者",password=secrets.token_urlsafe(24))
    text="渡口清晨，岸边有人等船。".encode()
    raw=b"\x00\x00\x00\x18ftypisom"+bytes(range(128))
    for kind in ("books","videos","music","audiobooks"):
        (root/kind/"甲").mkdir(parents=True)
        (root/kind/"乙").mkdir()
        if kind in ("music","audiobooks"):
            for folder in ["甲","乙"]:(root/kind/".family-inbox"/folder).mkdir(parents=True)
    for folder in ["甲","乙"]:(root/"books"/folder/"渡口.txt").write_bytes(text)
    (root/"videos"/"甲"/"渡口.mp4").write_bytes(raw)
    (root/"videos"/"甲"/"渡口.zh.srt").write_text("1\n00:00:00,000 --> 00:00:01,000\n启航。\n",encoding="utf8")
    for kind in ["music","audiobooks"]:
        (root/kind/"甲"/"外部.wav").write_bytes(sample(4))
        (root/kind/".family-inbox"/"甲"/"渡口.wav").write_bytes(sample(8))
    with instance(root,args.old_image,audio=True,videos=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",member)
        reader=Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        admin.call("/books/scan","POST")
        scan_video(admin)
        for kind in ("music","audiobooks"):admin.call("/"+kind+"/scan","POST")
        book=hashlib.sha256(text).hexdigest()
        reader.call("/books/"+book+"/shelf","PUT",{"on":True},204)
        reader.call("/books/"+book+"/progress","PUT",dict(page=0,offset=3,revision=0))
        reader.call("/books/"+book+"/bookmarks","POST",dict(page=0,offset=3))
    with instance(root,args.image,audio=True,videos=True) as (guest,_):
        admin.base=reader.base=guest.base
        reader.call("/originals/books",status=403)
        guest.call("/originals/videos",status=401)
        source=files(admin,"books")["甲/渡口.txt"]
        modify(reader,"books",source,"trash",status=403)
        modify(admin,"books",source,"move","乙",409)
        assert (root/"books"/"甲"/"渡口.txt").is_file() and (root/"books"/"乙"/"渡口.txt").is_file()
        modify(admin,"books",source,"move","")
        assert (root/"books"/"渡口.txt").read_bytes()==text and not (root/"books"/"甲"/"渡口.txt").exists()
        source=files(admin,"books")["渡口.txt"]
        recycle=modify(admin,"books",source,"trash")["id"]
        assert (root/"books"/".family-trash"/recycle).read_bytes()==text
        assert reader.call("/books/"+book)["offset"]==3
        (root/"books"/"渡口.txt").write_text("另一本书。",encoding="utf8")
        job(admin,recycle,"restore",status=409)
        job(admin,recycle,"restore","甲")
        assert (root/"books"/"甲"/"渡口.txt").read_bytes()==text
        assert (root/"books"/"渡口.txt").read_text("utf8")=="另一本书。"
        admin.call("/books/scan","POST")
        assert reader.call("/books/"+book)["offset"]==3
        assert book in str(reader.call("/me/bookmarks"))
        # Changing bytes between scan and confirmation must preserve the replacement.
        (root/"books"/"渡口.txt").write_text("现场修改。",encoding="utf8")
        modify(admin,"books",files(admin,"books")["渡口.txt"],"trash",status=409)
        pending,=admin.call("/originals/books/jobs")["items"]
        job(admin,pending["id"],"cancel")
        assert (root/"books"/"渡口.txt").read_text("utf8")=="现场修改。"
        copy=files(admin,"books")["乙/渡口.txt"]
        disposed=modify(admin,"books",copy,"trash")["id"]
        job(reader,disposed,"purge",status=403)
        job(admin,disposed,"purge")
        assert not (root/"books"/".family-trash"/disposed).exists()
        assert (root/"books"/"甲"/"渡口.txt").read_bytes()==text
        video=files(admin,"videos")["甲/渡口.mp4"]
        movie="/videos/"+video["id"]
        reader.call(movie+"/progress","PUT",dict(positionMs=3000,durationMs=9000,revision=0))
        tracks=reader.call(movie+"/subtitles")
        modify(admin,"videos",video,"move","乙")
        scan_video(admin)
        assert (root/"videos"/"乙"/"渡口.mp4").read_bytes()==raw
        assert tracks==reader.call(movie+"/subtitles") and "zh" in str(tracks)
        grant=reader.call(movie+"/play","POST")
        play_bytes(reader,grant["src"],raw)
        assert next(v for v in reader.call("/videos") if v["id"]==video["id"])["progress"]["positionMs"]==3000
        for kind in ["music","audiobooks"]:
            catalog=files(admin,kind)
            assert catalog["甲/外部.wav"]["reason"]=="目录只读"
            song=catalog[".family-inbox/甲/渡口.wav"]
            assert song["reason"]==""
            modify(admin,kind,catalog["甲/外部.wav"],"trash",status=409)
            if kind=="music":
                reader.call("/music/lists/favorites","PUT",dict(op="add",track=song["id"],revision=0))
                grant=reader.call("/music/queue/play","POST",{"list":"favorites"})
                player="/music/player"
            else:
                albums=reader.call("/audiobooks")["books"]
                album=next(b["id"] for b in albums if b["title"]=="甲")
                grant=reader.call("/audiobooks/"+album+"/play","POST")
                player="/listen"
            control=Client(guest.base,grant["control"])
            control.call(player,"PUT",dict(chapter=song["id"],positionMs=2200,durationMs=8000,revision=control.call(player)["progress"]["revision"]))
            modify(admin,kind,song,"move",".family-inbox/乙")
            admin.call("/"+kind+"/scan","POST")
            moved=files(admin,kind)[".family-inbox/乙/渡口.wav"]
            assert moved["id"]==song["id"]
            assert control.call(player)["progress"]["positionMs"]==2200
            play_bytes(reader,"/api/v1/play/audio/"+grant["stream"]+"/"+song["id"],sample(8))
            if kind=="music":
                # Rewriting a WAV ancillary chunk changes file bytes but keeps audio frames identical.
                import struct
                original=root/kind/moved["path"]
                tagged=bytearray(original.read_bytes())+b"JUNK"+struct.pack("<I",4)+b"tags"
                tagged[4:8]=struct.pack("<I",len(tagged)-8)
                original.write_bytes(tagged)
                admin.call("/music/scan","POST")
                assert files(admin,kind)[moved["path"]]["id"]==song["id"]
                assert control.call(player)["progress"]["positionMs"]==2200
            recycled=modify(admin,kind,moved,"trash")["id"]
            assert (root/kind/".family-inbox"/".family-trash"/recycled).is_file()
            admin.call("/"+kind+"/scan","POST")
            if kind=="music":assert not reader.call("/music/lists/favorites")["tracks"][0]["available"]
            job(admin,recycled,"restore")
            admin.call("/"+kind+"/scan","POST")
            assert files(admin,kind)[".family-inbox/乙/渡口.wav"]["id"]==song["id"]
            if kind=="music":assert reader.call("/music/lists/favorites")["tracks"][0]["available"]
        kept=modify(admin,"books",files(admin,"books")["甲/渡口.txt"],"trash")["id"]
        print("PASS account permissions, cold upgrade, exact originals, duplicate files, progress, bookmarks, subtitle association and audio queue identity after rescan",flush=True)
    if args.rollback:
        copy=base/"rollback"
        rollback(root/"data"/"reader.sqlite3",copy/"data")
        for kind in ["books","videos","music","audiobooks"]:shutil.copytree(root/kind,copy/kind)
        subprocess.run(["docker","run","--rm","--network","none","--user","0","--entrypoint","chown","--mount",
                        f"type=bind,source={(copy/'data').resolve()},target=/db",args.image,"-R","10001:10001","/db"],check=True)
        with instance(copy,args.old_image,audio=True,videos=True) as (guest,_):
            reader.base=guest.base
            assert reader.call("/videos")[0]["progress"]["positionMs"]==3000
        root=copy
    # Interruption after rename into the bin and before the database transaction commits.
    with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db:
        interrupted=secrets.token_hex(32)
        old_path,new_path="甲/链接.txt","乙/链接.txt"
        (root/"books"/old_path).write_bytes(text)
        os.link(root/"books"/old_path,root/"books"/new_path)
        db.execute("INSERT INTO original_jobs VALUES(?,?,?,?,?,?,?,?,?)",
                   (interrupted,"books",book,book,old_path,old_path,new_path,"move","pending"))
        db.execute("INSERT INTO locations VALUES(?,?)",(old_path,book))
        db.execute("UPDATE original_jobs SET state='pending' WHERE id=?",[kept])
        db.execute("INSERT INTO locations VALUES(?,?)",["甲/渡口.txt",book])
        db.commit()
    with instance(root,args.image,audio=True,videos=True) as (guest,_):
        admin.base=reader.base=guest.base
        jobs={j["id"]:j for j in admin.call("/originals/books/jobs")["items"]}
        assert jobs[kept]["state"]=="trashed" and jobs[interrupted]["state"]=="pending"
        assert (root/"books"/old_path).exists() and (root/"books"/new_path).exists()
        job(admin,interrupted,"cancel",status=409)
        job(admin,interrupted,"retry")
        assert not (root/"books"/old_path).exists() and (root/"books"/new_path).read_bytes()==text
        assert "甲/渡口.txt" not in files(admin,"books")
        job(admin,kept,"restore")
        assert reader.call("/books/"+book)["offset"]==3 and book in str(reader.call("/me/bookmarks"))
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as run:
                assert "restored" in run(Path(__file__).with_name("originals_browser.cjs"))
            assert (root/"books"/"乙"/"渡口.txt").read_bytes()==text
        if args.serial:
            source,target=("乙","甲") if args.browser else ("甲","乙")
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,dict(login,source=source,target=target),scenario="android_originals.cjs")
                assert (root/"books"/target/"渡口.txt").read_bytes()==text
                assert not (root/"books"/source/"渡口.txt").exists()
                assert reader.call("/books/"+book)["offset"]==3
                print("PASS Android file manager, actual original moved with personal progress intact",flush=True)
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
        print("PASS restart reconciliation, bin recovery and preserved reader location",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--rollback",action="store_true")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-originals-") as tmp:
        exercise(parser.parse_args(),Path(tmp))
