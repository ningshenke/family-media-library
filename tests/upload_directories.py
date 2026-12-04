"""Exercise destination-aware book and movie uploads with disposable accounts and originals."""
import argparse
import hashlib
from pathlib import Path
import secrets
import shutil
import sqlite3
from contextlib import closing
import subprocess
import sys
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from android_session import install_emulator_apk, run_webview, tap_control
from notebook import Client, instance

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_70 import rollback


def spec(name, raw, **options):
    return dict(name=name, size=len(raw), sha256=hashlib.sha256(raw).hexdigest(), **options)


def book(data, **options):
    return spec("渡口.txt", data, requestId=secrets.token_hex(16), onConflict="fail", **options)


def append(user, task, pos, data):
    user.call(task + "?offset=" + str(pos), "PUT", data)


def exercise(args, root):
    login = dict(name="馆员", password=secrets.token_urlsafe(24))
    member = dict(name="读者", password=secrets.token_urlsafe(24))
    text = "雾散了，船到了渡口。".encode()
    old = book(text)
    # Container header for persistence and byte-identity checks. The browser scenario records a playable video.
    raw = b"\0\0\0\x18ftypisom" + bytes(128)
    clip = spec("渡口.mp4", raw)
    folders = ["甲", "乙"]
    with instance(root, args.old_image, videos=True) as (guest, cid):
        code = subprocess.check_output(["docker", "exec", cid, "reader-rs-server", "setup-code"], text=True).strip()
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", member)
        reader = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        for endpoint, create, content in [("book-uploads",old,text),("video-uploads",clip,raw)]:
            task = admin.call("/"+endpoint, "POST", create)
            append(admin, "/"+endpoint+"/"+task["id"], 0, content[:8])
    with instance(root, args.image, videos=True) as (guest, _):
        admin.base = reader.base = guest.base
        guest.call("/upload-directories/books", status=401)
        reader.call("/upload-directories/videos", status=403)
        reader.call("/upload-directories/books", "POST", dict(folder="", name="甲"), 403)
        for kind in ["books","videos"]:
            route = "/upload-directories/"+kind
            admin.call(route+"?"+urlencode({"folder":"../"}), status=400)
            for name in folders:
                assert admin.call(route,"POST",dict(folder="",name=name))["folder"] == name
            assert admin.call(route)["children"] == folders[::-1]  # lexical Unicode order
            admin.call(route,"POST",dict(folder="",name=folders[0]),409)
        admin.call("/settings/book-uploads","PUT",dict(memberUpload=False))
        reader.call("/upload-directories/books",status=403)
        admin.call("/settings/book-uploads","PUT",dict(memberUpload=True))
        assert reader.call("/upload-directories/books")["children"]
        # Old receipts keep their directory package after the schema upgrade.
        for endpoint, create, content in [("book-uploads",old,text),("video-uploads",clip,raw)]:
            pending=admin.call("/"+endpoint,"POST",create)
            assert pending["directory"] is None and pending["received"]==8
            url="/"+endpoint+"/"+pending["id"]
            append(admin,url,8,content[8:])
            admin.call(url+"/finish","POST")
        assert (root/"books"/"上传"/"渡口（TXT）"/"渡口.txt").read_bytes()==text
        assert (root/"videos"/"上传"/"渡口.mp4"/"渡口.mp4").read_bytes()==raw
        requests = [book(text,directory=d) for d in folders]
        reserved = reader.call("/book-uploads/batch","POST",requests)
        assert len({x["id"] for x in reserved})==2
        reader.call("/book-uploads","POST",dict(requests[0],directory=""),409)
        items=[]
        for request,task in zip(requests,reserved):
            items.append(("book-uploads",request,task["id"],text,reader))
        for d in folders:
            create = dict(clip,directory=d)
            task = admin.call("/video-uploads","POST",create)
            items.append(("video-uploads",create,task["id"],raw,admin))
        for endpoint,request,id_,content,actor in items:
            append(actor,"/"+endpoint+"/"+id_,0,content[:8])
    if args.rollback:
        target = root/"rollback"
        rollback(root/"data"/"reader.sqlite3",target/"data")
        for group in ["books","videos"]:
            shutil.copytree(root/group,target/group)
        subprocess.run(["docker","run","--rm","--network","none","--user","0","--entrypoint","chown",
                        "--mount",f"type=bind,source={(target/'data').resolve()},target=/db",args.image,
                        "-R","10001:10001","/db"],check=True)
        with instance(target,args.old_image,videos=True) as (guest,_):
            admin.base=reader.base=guest.base
            assert admin.call("/video-uploads")==[] and reader.call("/book-uploads")==[]
            assert admin.call("/books/"+old["sha256"])["pages"]>0
        root=target
    with instance(root,args.image,videos=True) as (guest,_):
        admin.base=reader.base=guest.base
        for endpoint,req,id_,content,actor in items:
            task=actor.call("/"+endpoint,"POST",req)
            assert task["id"]==id_ and task["received"]==8
            url="/"+endpoint+"/"+id_
            append(actor,url,8,content[8:])
            assert actor.call(url+"/finish","POST")["state"]=="complete"
            assert actor.call(url+"/finish","POST")["state"]=="complete"
            group="books" if endpoint=="book-uploads" else "videos"
            assert (root/group/req["directory"]/req["name"]).read_bytes()==content
        # A fresh name collision is local to the chosen folder. The book policy still applies.
        reader.call("/book-uploads","POST",book(text,directory="甲"),409)
        renamed=reader.call("/book-uploads","POST",dict(book(text,directory="甲"),onConflict="rename"))
        url="/book-uploads/"+renamed["id"]
        append(reader,url,0,text)
        reader.call(url+"/finish","POST")
        assert (root/"books"/"甲"/"渡口 (2).txt").read_bytes()==text
        direct=book(text,directory="")
        task=reader.call("/book-uploads","POST",direct)
        url="/book-uploads/"+task["id"]
        append(reader,url,0,text)
        reader.call(url+"/finish","POST")
        assert (root/"books"/"渡口.txt").read_bytes()==text
        assert "渡口" in str(reader.call("/books/"+old["sha256"]+"/pages/0"))
        print("PASS destination-scoped reservations, permissions, legacy receipts, same-name originals, persistent offsets and reading",flush=True)
        if args.rollback:
            print("PASS isolated rollback and re-upgrade preserving four pending uploads and both accounts",flush=True)
        if args.browser:
            (root/"手机读本.txt").write_text("这是一段现场上传的书中文字。",encoding="utf8")
            with browser_session(guest.base,root,login["password"]) as run:
                assert "played" in run(Path(__file__).with_name("upload_directories_browser.cjs"))
            assert (root/"books"/"甲"/"随身"/"手机读本.txt").read_text("utf8").startswith("这是一段")
            assert (root/"videos"/"乙"/"测试短片.webm").stat().st_size>100
            print("PASS mobile-width browser directory selection, nested folder creation, book reading and WebM playback",flush=True)

        if args.serial:
            phone(args,root,guest.base,login)
        # Materialize the crash window after publication but before the SQLite commit.
        interrupted=[]
        for endpoint,group,name,content in [("book-uploads","books","再开.txt",text),("video-uploads","videos","再开.mp4",raw)]:
            create=spec(name,content,directory="甲")
            if group=="books":create["requestId"]=secrets.token_hex(16)
            task=admin.call("/"+endpoint,"POST",create)
            url="/"+endpoint+"/"+task["id"]
            append(admin,url,0,content)
            interrupted.append((url,task,group,name,content))
    with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db:
        for url,task,group,name,content in interrupted:
            table="book_uploads" if group=="books" else "video_uploads"
            db.execute("UPDATE "+table+" SET state='publishing' WHERE id=?",[task["id"]])
            (root/group/".reader-uploads"/task["id"]/name).rename(root/group/"甲"/name)
        db.commit()
    with instance(root,args.image,videos=True) as (guest,_):
        admin.base=guest.base
        for url,task,group,name,content in interrupted:
            if group=="books":assert admin.call(url)["state"]=="complete"
            else:admin.call(url,"DELETE",status=409)
            assert admin.call(url+"/finish","POST")["state"]=="complete"
            assert (root/group/"甲"/name).read_bytes()==content
            assert not (root/group/".reader-uploads"/task["id"]).exists()
        print("PASS restart and recovery between original-file publication and database commit",flush=True)


def phone(args,root,base,login):
    adb=install_emulator_apk(args)
    filename="family-folder-"+secrets.token_hex(4)+".txt"
    local=root/filename
    local.write_text("掌上书库指定目录。",encoding="utf8")
    try:
        device="/sdcard/Download/"+filename
        adb("push",str(local),device)
        adb("shell","am","broadcast","-a","android.intent.action.MEDIA_SCANNER_SCAN_FILE","-d","file://"+device)
        def scenario(mode,enter=False):
            run_webview(args,adb,base,dict(login,filename=filename),scenario="android_upload_directory.cjs",enter=enter,extra_args=(mode,))
        scenario("pick",True)
        tap_control(adb,"content-desc","Show roots")
        tap_control(adb,"text","Downloads")
        tap_control(adb,"content-desc","Search")
        adb("shell","input","text",filename)
        adb("shell","input","keyevent","KEYCODE_ENTER")
        tap_control(adb,"text",filename,resource="android:id/title")
        scenario("read")
        assert (root/"books"/"乙"/filename).read_bytes()==local.read_bytes()
        print("PASS Android system picker, chosen directory, uploaded original and WebView reading",flush=True)
    finally:
        adb("shell","am","force-stop","dev.readerrs.app")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--rollback",action="store_true")
    with tempfile.TemporaryDirectory(prefix="family-destinations-") as tmp:
        exercise(parser.parse_args(),Path(tmp))
