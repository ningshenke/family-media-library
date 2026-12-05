"""Download an actual rendered subtitle copy, interrupt it and recover it across origins."""
import argparse
from copy import copy
import hashlib
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import time
from threading import Event
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request

from address_recovery import launcher, origin, screen
from android_session import enter_room, install_emulator_apk, run_webview, tap_control
from browser_session import browser_session
from moved_annotations import tap_prefix
from moved_downloads import endpoint, Traffic
from notebook import Client, HTTP, instance
from openlist import FOLDER, docker, storage, wav
from styled_subtitles import SCRIPT

CHUNK = 2 * 1024 * 1024
TITLE = "家庭短片.mp4"
CAPTION = "家庭短片.中文.ass"


def media(url, session, method="GET", status=200, **headers):
    if session:
        headers["Authorization"] = "Bearer " + session
    try:
        res = HTTP.open(Request(url, headers=headers, method=method), timeout=60)
    except HTTPError as exc:
        res = exc
    with res:
        assert res.status == status, (res.status, status)
        return res.headers, res.read()


def movie(ffmpeg, path):
    subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=black:s=640x384:r=24:d=3",
                    "-f", "lavfi", "-i", "testsrc2=size=640x384:rate=24:duration=11,noise=alls=65:allf=t+u:all_seed=42",
                    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", "-crf", "20",
                    "-pix_fmt", "yuv420p", "-threads", "2", str(path)], check=True)


def exercise(args, root):
    movie(args.ffmpeg, root / "film.mp4")
    source = root / "source"
    source.mkdir()
    auth = dict(name="家人", password=secrets.token_urlsafe(22))
    admin_auth = dict(name="馆员", password=secrets.token_urlsafe(22))
    if args.apk:
        if args.old_apk:
            prior = copy(args)
            prior.apk = args.old_apk
            install_emulator_apk(prior)
        adb = install_emulator_apk(args)
    def view(base, mode, enter=False):
        return run_webview(args, adb, base, auth, "android_nas_styled_download.cjs", enter, (mode,))

    with storage(None, wav(), (root/"film.mp4").read_bytes()) as (nas, secret, box):
        docker("exec","-i",box,"tee","/tmp/media/"+CAPTION,data=SCRIPT.encode())
        docker("exec","-i",box,"tee","/tmp/media/家庭短片.另一版.ass",data=SCRIPT.replace("FF0000&","00FF00&").encode())
        with instance(source, args.image) as (guest, server):
            code=docker("exec",server,"reader-rs-server","setup-code").decode().strip()
            admin=Client(guest.base, guest.call("/auth/setup","POST",dict(admin_auth,code=code))["token"])
            admin.call("/users","POST",auth)
            session=guest.call("/auth/login","POST",auth)["token"]
            member=Client(guest.base,session)
            cfg=dict(name="家庭目录",base=nas,root=FOLDER,members=[auth["name"]],enabled=True)
            catalog="/nas/"+admin.call("/nas","POST",dict(cfg,token=secret))["id"]
            admin.call(catalog+"/scan","POST")
            item,=member.call("/offline/media?kind=nas&q=.mp4")["items"]
            assert item["hasStyledSubtitles"]
            file=catalog+"/files/"+item["id"]
            sidecars=member.call(file+"/download-guide")["sidecars"]
            sid=next(s["id"] for s in sidecars if s["name"]==CAPTION)
            track=file+"/sidecars/"+sid
            member.call(track+"/download","POST",timeout=120)
            url=guest.base+"/api/v1"+track+"/download"
            headers, rendered=media(url,session)
            digest=hashlib.sha256(rendered).hexdigest()
            etag=headers["ETag"]
            assert etag=='"sha256-'+digest+'"' and len(rendered)>CHUNK*2
            assert media(url,session,"HEAD")[0]["Content-Length"]==str(len(rendered))
            assert media(url,session,Range="bytes=0-15",status=206,**{"If-Match":etag})[1]==rendered[:16]
            media(url,session,status=412,Range="bytes=0-15",**{"If-Match":'"different"'})
            media(url,None,status=401)
            assert media(guest.base+"/api/v1"+file+"/download",session)[1]==(root/"film.mp4").read_bytes()
            admin.call(catalog,"PUT",dict(cfg,revision=1,members=[]))
            media(url,session,status=404)
            admin.call(catalog,"PUT",dict(cfg,revision=2))
            print("PASS original bytes, digest of rendered bytes, range, wrong validator and withdrawn access",flush=True)
            if args.browser:
                traffic = Traffic()
                delayed = []
                def slow_prepare(method, path, _headers, _body):
                    if args.slow_prepare and not delayed and method == "POST" and path.endswith("/download"):
                        delayed.append(path)
                        time.sleep(47)
                    return False
                traffic.interrupt = slow_prepare
                with endpoint(guest.base, traffic) as browser_url, browser_session(browser_url,root,auth["password"]) as run:
                    run(Path(__file__).with_name("nas_styled_download_browser.cjs"))
                if args.slow_prepare:
                    assert len(delayed) == 1
                    print("PASS download preparation remained active across a 47-second wait", flush=True)
                print("PASS browser chose an online track, resumed after 2 MiB and decoded the chosen subtitle offline",flush=True)
            if args.apk:
                traffic=Traffic(CHUNK)
                with endpoint(guest.base,traffic) as old:
                    view(old,"open",True)
                    view(old,"partial")
                    assert traffic.ranges==[0,CHUNK],traffic.ranges
        if not args.apk:
            return
        # Copy the stopped library without the disposable video cache. The new server must render again.
        destination=root/"destination"
        destination.mkdir()
        shutil.copytree(source/"data",destination/"data",ignore=shutil.ignore_patterns("cache"))
        reassigned=Traffic()
        target=Traffic()
        with endpoint(None,reassigned,urlsplit(old).port), instance(destination,args.image) as (guest,_), endpoint(guest.base,target) as new:
            run_webview(args,adb,new,auth,"android_address_recovery.cjs",True,("login",))
            def recover():
                launcher(adb)
                tap_control(adb,"text","换址后找回旧下载")
                tap_control(adb,"text","选择旧地址")
                tap_control(adb,"text",origin(old))
                tap_control(adb,"text","接续未完成的影音下载")
                tap_prefix(adb,TITLE+" · 已下载")
                tap_control(adb,"text","接到新地址")
            waiting, release = Event(), Event()
            def hold_prepare(method, path, _headers, _body):
                if method == "POST" and "/sidecars/" in path and path.endswith("/download"):
                    waiting.set()
                    release.wait(55)
                    return True
                return False
            target.interrupt = hold_prepare
            try:
                recover()
                assert waiting.wait(20), "Native client did not request the selected track"
                tap_control(adb, "text", "暂停接续")
                screen(adb, "已暂停。已复制到新地址的分片可以继续使用。")
                assert not target.ranges
            finally:
                release.set()
                del target.interrupt
            target.changed=True
            recover()
            screen(adb,"影音文件或播放版本已变化")
            assert not target.ranges
            target.changed=False
            recover()
            run_webview(args,adb,new,auth,"android_moved_downloads.cjs",False,("done",TITLE))
            expected=list(range(CHUNK,len(rendered),CHUNK))
            assert target.ranges==expected, (target.ranges,expected)
            assert reassigned.calls==0
        enter_room(adb,origin(new),offline=True)
        run_webview(args,adb,new,dict(auth,digest=digest),"android_nas_styled_download.cjs",False,("offline",))
        print("PASS upgraded APK preserved the selected track across migration, rejected a changed validator, retrieved only the suffix and cold-played the exact bytes with both servers stopped",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--slow-prepare",action="store_true",help="hold the first browser download preparation for 47 seconds")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--old-apk",type=Path)
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    with tempfile.TemporaryDirectory(prefix="family-nas-styled-download-") as temp:
        exercise(parser.parse_args(),Path(temp))
