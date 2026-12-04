"""Exercise downloaded household media against the OpenList Local driver and two device sessions."""
import argparse
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request

from android_session import enter_room, install_emulator_apk, run_webview
from audio_uploads import sample
from browser_session import browser_session
from music_lists import until
from notebook import Client, HTTP, instance
from openlist import docker, FOLDER, NAME, storage
import nas_activity


def mobile(args, guest, login, container, nas, position, observer):
    adb = install_emulator_apk(args)
    def web(mode, enter=False):
        run_webview(args, adb, guest.base, login, "android_nas_offline.cjs", enter, (mode,))
    try:
        web("login", True)
        web("download")
        started=int(time.time()*1000)
        docker("pause", container)
        try:
            docker("pause", nas)
            try:
                origin = "http://10.0.2.2:"+str(urlsplit(guest.base).port)
                enter_room(adb, origin, offline=True)
                web("play")
                def audible(title):
                    return any("package=dev.readerrs.app" in s and "PLAYING(3)" in s and any(title in line and "description=" in line for line in s.splitlines())
                               for s in adb("shell","dumpsys","media_session").split("ownerPid="))
                until(lambda: audible(NAME), "native offline MediaSession playback", 25)
                adb("shell", "input", "keyevent", "KEYCODE_SLEEP")
                time.sleep(6)
                assert audible(NAME)
                adb("shell","cmd","media_session","dispatch","next")
                until(lambda: audible("江畔续章.wav"),"second downloaded chapter",10)
                time.sleep(2)
                adb("shell", "cmd", "media_session", "dispatch", "pause")
                time.sleep(1)
                adb("shell","input","keyevent","KEYCODE_WAKEUP")
                adb("shell","wm","dismiss-keyguard")
            finally:
                docker("unpause", nas)
        finally:
            docker("unpause", container)
        web("sync")
        until(lambda: position(NAME)["positionMs"]>=4500 and position("江畔续章.wav")["positionMs"]>=1000, "background checkpoint synced", 15)
        if args.statistics:
            until(lambda:nas_activity.recent(observer,started,"music")>=5500,"downloaded background audio intervals",20)
            nas_activity.online_audio(args,adb,guest,login,observer)
        print("PASS APK cold offline launch, native lock-screen audio from downloaded chunks, reconnected position", flush=True)
    finally:
        adb("shell","am","force-stop","dev.readerrs.app")


def exercise(args, root):
    login = {"name":"馆员","password":secrets.token_urlsafe(22)}
    member = {"name":"家人","password":secrets.token_urlsafe(22)}
    audio = sample(36, 44100)
    clip = root/"fixture.mp4"
    subprocess.run([args.ffmpeg,"-hide_banner","-loglevel","error","-f","lavfi","-i","color=c=blue:s=160x96:r=12",
                    "-t","15","-c:v","libx264","-pix_fmt","yuv420p","-movflags","+faststart",str(clip)],check=True)
    with instance(root,args.image) as (guest, container), storage(None,audio,clip.read_bytes()) as (base,token,nas):
        code = docker("exec",container,"reader-rs-server","setup-code").decode().strip()
        admin = Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",member)
        other = Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        cfg = dict(name="家庭目录",base=base,root=FOLDER,enabled=True,direct=True,token=token)
        lib = admin.call("/nas","POST",cfg)["id"]
        del cfg["token"]
        path = "/nas/"+lib
        def write(name, data):
            docker("exec","-i",nas,"tee","/tmp/media/"+name,data=data)
        write("专辑/江畔续章.wav",sample(9))
        write("专辑/江畔朗读.lrc","[00:00.1]河边\n[00:03.0]乘舟".encode())
        write("家庭短片.zh.vtt","WEBVTT\n\n00:00:00.000 --> 00:00:13.000\n江边\n".encode())
        admin.call(path+"/scan","POST")
        def search(client,q):
            return client.call("/offline/media?"+urlencode({"kind":"nas","q":q}))["items"]
        assert not search(other,"江畔")
        rows = search(admin,"江畔")
        assert len(rows)==2
        song = next(m for m in rows if m["title"]==NAME)
        film, = search(admin,"家庭短片")
        assert film["kind"]=="video" and song["library"]==lib
        def route(item):
            return path+"/files/"+item["id"]
        def progress(client,item):
            return search(client,item["title"])[0]["progress"]
        def request(client, method, expect, **headers):
            if client.token:
                headers["Authorization"]="Bearer "+client.token
            req=Request(guest.base+"/api/v1"+route(song)+"/download",headers=headers,method=method)
            try:
                response=HTTP.open(req,timeout=10)
            except HTTPError as e:
                response=e
            with response:
                assert response.status==expect,(response.status,expect)
                return response.headers,response.read()
        request(guest,"HEAD",401)
        request(other,"HEAD",404)
        h,_=request(admin,"HEAD",200)
        assert h["ETag"] and int(h["Content-Length"])==len(audio)
        _,part=request(admin,"GET",206,Range="bytes=-100",**{"If-Match":h["ETag"]})
        assert part==audio[-100:]
        request(admin,"GET",412,Range="bytes=0-32",**{"If-Match":'"other"'})
        targets=[{"library":lib,"work":m["id"],"kind":m["kind"]} for m in [song,film]]
        assert all(r["unavailable"] for r in other.call("/offline/media/positions","POST",targets))
        def permit(revision, yes):
            admin.call(path,"PUT",dict(cfg,revision=revision,members=[member["name"]] if yes else []))
        permit(1,True)
        revoked=nas_activity.accounting(admin,other,song,film,path) if args.statistics else None
        baseline=progress(other,song)
        other.call(route(rows[1] if rows[0]==song else rows[0])+"/progress","PUT",dict(revision=0,positionMs=700))
        other.call(route(song)+"/download-progress","PUT",dict(baseline,positionMs=100),409)
        print("PASS private search, authenticated Range in direct mode, changed validator and cross-track conflict",flush=True)
        if args.browser:
            started=int(time.time()*1000)
            with browser_session(guest.base,root,member["password"]) as check:
                def scene(name):
                    return check(Path(__file__).with_name("nas_offline_"+name+".cjs"))
                assert "offline" in scene("browser")
                other.call(route(film)+"/progress","PUT",dict(revision=0,positionMs=9000))
                assert "synced" in scene("sync")
                assert abs(progress(other,film)["positionMs"]-4000)<300
                assert abs(progress(other,song)["positionMs"]-3000)<300
                assert abs(progress(other,next(m for m in rows if m!=song))["positionMs"]-2000)<300
                if args.statistics:
                    for kind in ("music","video"):
                        until(lambda:nas_activity.recent(other,started,kind)>300,"offline browser "+kind+" time",16)
                    held_since=int(time.time()*1000)
                    assert "pending" in scene("hold")
                permit(2,False)
                if revoked: revoked()
                assert "blocked" in scene("revoked")
                if args.statistics:
                    assert nas_activity.recent(other,held_since,"video")==0
                    cfg["direct"]=False
                permit(3,True)
                assert "restored" in scene("restored")
                if args.statistics:
                    until(lambda:nas_activity.recent(other,held_since,"video")>=650,"offline intervals after permission restored",15)
                    ms=nas_activity.recent(other,held_since,"video")
                    assert ms<3500,ms
                    online=int(time.time()*1000)
                    assert "calendar" in scene("activity")
                    ms=nas_activity.recent(other,online,"video")
                    assert 1050<=ms<4500,ms
                    time.sleep(1)
                    assert nas_activity.recent(other,online,"video")==ms
                    print("PASS actual online video and offline audio/video in member calendar; pause and seeking add no media time",flush=True)
            print("PASS browser resumed partial audio, played cached audio/video/subtitles offline, resolved conflict and rechecked permissions",flush=True)
        if args.serial:
            if args.statistics and not args.browser:
                cfg["direct"]=False
                permit(2,True)
            mobile(args, guest, login, container, nas, lambda name: search(admin,name)[0]["progress"],admin)
        write("专辑/"+NAME,sample(1))
        admin.call(path+"/scan","POST")
        old, video=admin.call("/offline/media/positions","POST",targets)
        assert old["unavailable"] and "progress" in video
        assert search(admin,NAME)[0]["id"]!=song["id"]
        print("PASS replaced original did not inherit offline bytes or positions",flush=True)
        if args.statistics and args.old_image:
            now=int(time.time()*1000)
            edges=[now-3*86400000,now+1000]
            before=nas_activity.summary(other,edges)
    if args.statistics and args.old_image:
        for image in [args.old_image,args.image]:
            with instance(root,image) as (guest,_):
                other.base=guest.base
                result=nas_activity.summary(other,edges)
                assert before["buckets"]==result["buckets"]
                if image==args.image: assert before["works"]==result["works"]
                else: assert not other.call("/offline/identity").get("nasActivityVersion")
        print("PASS previous image retained totals and re-upgrade restored per-work household titles",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--old-image")
    parser.add_argument("--statistics",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-nas-download-") as directory:
        exercise(parser.parse_args(),Path(directory))
