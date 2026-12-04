"""Check native household audio credentials, resumable progress and Android's actual media session."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import time
from xml.etree import ElementTree
from urllib.parse import urlencode, urlsplit

from android_session import enter_room, install_emulator_apk, run_webview
from audio_uploads import sample
from music_lists import until
from notebook import Client, instance
from openlist import FOLDER, NAME, docker, get_slice, storage

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_90 import rollback


def mobile(args,guest,login,observer,files,revoke,nas):
    adb=install_emulator_apk(args)
    def state():
        sections=adb("shell","dumpsys","media_session").split("ownerPid=")
        return next((s for s in sections if "package=dev.readerrs.app" in s and "state=PlaybackState" in s),"")
    def active(title,playing=True):
        media=state()
        return ("PLAYING(3)" if playing else "PAUSED(2)") in media and any(
            title in line and "description=" in line for line in media.splitlines())
    def progress(i):
        return observer.call(files[i]+"/play","POST")["positionMs"]
    try:
        run_webview(args,adb,guest.base,login,"android_nas_listening.cjs")
        docker("exec",nas,"mv","/tmp/media","/tmp/away")
        try:
            run_webview(args,adb,guest.base,login,"android_nas_listening.cjs",enter=False,extra_args=("handoff",))
            def saw_network_failure():
                pid=adb("shell","pidof","dev.readerrs.app")
                return "Response code: 502" in adb("logcat","-d","--pid="+pid,"-s","ExoPlayerImplInternal:E")
            until(saw_network_failure,"player encountered actual unavailable NAS stream",22)
        finally:
            docker("exec",nas,"mv","/tmp/away","/tmp/media")
        until(lambda:active("第2章.wav"),"native audio reconnects after storage returns",25)
        until(lambda:progress(0)>=1000,"first chapter has reached its lyric cue",12)
        adb("shell","cmd","media_session","dispatch","pause")
        until(lambda:active("第2章.wav",False),"pause for native lyric selection",10)
        labels=[]
        def has_lyric():
            xml=adb("exec-out","uiautomator","dump","/dev/tty")
            if "<hierarchy" not in xml: return False
            tree=ElementTree.fromstring(xml[xml.index("<hierarchy"):xml.index("</hierarchy>")+len("</hierarchy>")])
            labels[:]=[n.get("text","") for n in tree.iter("node") if n.get("text")]
            return any("风起" in label for label in labels)
        try:
            until(has_lyric,"native synced lyric returns after storage reconnects",14)
        except AssertionError:
            print("Native player labels:",labels,flush=True)
            raise
        adb("shell","cmd","media_session","dispatch","play")
        print("PASS native player and timed lyrics recovered after a real NAS transfer failure",flush=True)
        adb("shell","input","keyevent","KEYCODE_HOME")
        adb("shell","input","keyevent","KEYCODE_SLEEP")
        start=progress(0)
        until(lambda:progress(0)>start+1500,"server sees advancing screen-off audio",16)
        adb("shell","cmd","media_session","dispatch","next")
        until(lambda:active("第10章.wav"),"next chapter while locked",16)
        until(lambda:progress(1)>1000,"cross-device next chapter checkpoint",16)
        adb("shell","cmd","media_session","dispatch","previous")
        until(lambda:active("第2章.wav"),"previous chapter while locked",16)
        until(lambda:active("第10章.wav"),"automatic next chapter while locked",28)
        until(lambda:observer.call(files[0]+"/play","POST")["finished"],"completed chapter saved after natural transition",12)
        time.sleep(2)
        adb("shell","cmd","media_session","dispatch","pause")
        until(lambda:active("第10章.wav",False),"system pause",12)
        until(lambda:progress(1)>=1000,"paused checkpoint",12)
        saved=progress(1)
        print("PASS native Media3 playback advances behind HOME and the lock screen; next, previous and pause update the server",flush=True)

        adb("shell","input","keyevent","KEYCODE_WAKEUP")
        adb("shell","wm","dismiss-keyguard")
        adb("shell","am","force-stop","dev.readerrs.app")
        enter_room(adb,"http://10.0.2.2:"+str(urlsplit(guest.base).port))
        until(lambda:active("第10章.wav",False),"cold recovery opens selected chapter paused",28)
        assert abs(progress(1)-saved)<500
        adb("shell","cmd","media_session","dispatch","play")
        until(lambda:active("第10章.wav"),"resume recovered queue",12)
        revoke()
        until(lambda:"PLAYING(3)" not in state(),"revoked library stops playback even with buffered audio",18)
        print("PASS process restart recovered the checkpoint paused; revoking authorization stopped native playback",flush=True)
    finally:
        adb("shell","input","keyevent","KEYCODE_WAKEUP")
        adb("shell","wm","dismiss-keyguard")
        adb("shell","am","force-stop","dev.readerrs.app")


def exercise(root,args):
    owner={"name":"馆员","password":secrets.token_urlsafe(24)}
    family={"name":"家人","password":secrets.token_urlsafe(24)}
    wave=sample(48)
    first=sample(19)
    with storage(None,wave,b"video fixture") as (base,token,nas):
        folder="/tmp/media/有声书/江航"
        docker("exec",nas,"mkdir","-p",folder)
        for name in ("第2章.wav","第10章.wav"):
            docker("exec",nas,"cp","/tmp/media/专辑/"+NAME,folder+"/"+name)
        docker("exec","-i",nas,"tee",folder+"/第2章.wav",data=first)
        docker("exec","-i",nas,"tee",folder+"/第2章.lrc",data="[00:01.00]风起".encode())
        with instance(root,args.old_image) as (guest,cid):
            code=docker("exec",cid,"reader-rs-server","setup-code").decode().strip()
            key=guest.call("/auth/setup","POST",dict(owner,code=code))["token"]
            admin=Client(guest.base,key)
            admin.call("/users","POST",family)
            member_key=guest.call("/auth/login","POST",family)["token"]
            definition={"name":"家中音频","base":base,"root":FOLDER,"enabled":True,"members":["家人"]}
            lib=admin.call("/nas","POST",dict(definition,token=token))["id"]
            catalog="/nas/"+lib
            admin.call(catalog+"/scan","POST")
        with instance(root,args.image) as (guest,server):
            with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db:
                assert db.execute("pragma user_version").fetchone()==(56,)
            admin,member=Client(guest.base,key),Client(guest.base,member_key)
            names=["第2章.wav","第10章.wav",NAME,"家庭短片.mp4"]
            ids=[admin.call(catalog+"/files?"+urlencode({"query":n}))["items"][0]["id"] for n in names]
            paths=[catalog+"/files/"+fid for fid in ids]
            # Multiple phones can request a play URL at the same time that progress is written.
            try:
                with ThreadPoolExecutor(max_workers=8) as callers:
                    list(callers.map(lambda i: admin.call(paths[i%2]+"/play","POST"),range(24)))
            except AssertionError:
                log=subprocess.check_output(["docker","logs",server],stderr=subprocess.STDOUT).decode(errors="replace").lower()
                print("Concurrent playback requests failed; SQLite busy:", "database is locked" in log,flush=True)
                raise
            def new(client,i,auto=True): return client.call(paths[i]+"/listen","POST",{"autoNext":auto})
            grant=new(admin,0,False)
            api=Client(guest.base,grant["control"])
            plan=api.call("/nas/listen")
            assert plan["kind"]=="audiobook" and not plan["autoNext"]
            assert [c["id"] for c in plan["chapters"]]==ids[:2]
            assert plan["progress"]["positionMs"]==0
            stream=guest.base+"/api/v1/nas/audio/"+grant["stream"]+"/"
            get_slice(stream+ids[0],206,first)
            get_slice(stream+ids[2],404)
            api.call("/nas",status=401)
            Client(guest.base,grant["stream"]).call("/nas/listen",status=404)
            guest.call(paths[0]+"/listen","POST",{"autoNext":True},401)
            admin.call(paths[3]+"/listen","POST",{"autoNext":True},404)
            assert api.call("/nas/listen/guide/"+ids[0])["lines"][0]["text"]=="风起"
            api.call("/nas/listen/guide/"+ids[2],status=404)
            rate=api.call("/nas/listen/rate","PUT",{"percent":125})
            assert rate["ratePercent"]==125 and api.call("/nas/listen")["ratePercent"]==125
            point={"chapter":ids[0],"positionMs":19000,"durationMs":19000,"finished":True,"revision":plan["progress"]["revision"]}
            cursor=api.call("/nas/listen","PUT",point)["revision"]
            assert cursor==api.call("/nas/listen","PUT",point)["revision"]
            api.call("/nas/listen","PUT",dict(point,revision=0),409)
            assert admin.call(paths[0]+"/play","POST")["finished"]
            point.update(chapter=ids[1],positionMs=4400,durationMs=48000,revision=cursor,finished=False)
            cursor=api.call("/nas/listen","PUT",point)["revision"]
            assert admin.call(paths[1]+"/play","POST")["positionMs"]==4400
            assert member.call(paths[1]+"/play","POST")["positionMs"]==0
            member.call("/listen/recover","POST",{"id":grant["recovery"]},404)
            restored=admin.call("/listen/recover","POST",{"id":grant["recovery"]})
            api.call("/nas/listen",status=404)
            get_slice(stream+ids[1],404)
            active=Client(guest.base,restored["control"])
            assert active.call("/nas/listen")["progress"]=={"chapter":ids[1],"positionMs":4400,"durationMs":48000,"revision":cursor}
            web=admin.call(paths[0]+"/play","POST")
            admin.call(paths[0]+"/progress","PUT",{"positionMs":7500,"revision":web["revision"]})
            active.call("/nas/listen","PUT",dict(point,revision=cursor),409)
            admin.call("/listen/recover","POST",{"id":grant["recovery"]},409)
            get_slice(guest.base+"/api/v1/nas/audio/"+restored["stream"]+"/"+ids[1],409)
            music=Client(guest.base,new(member,2)["control"]).call("/nas/listen")
            assert music["kind"]=="music" and [c["id"] for c in music["chapters"]]==[ids[2]]
            def revoke(): admin.call(catalog,"PUT",dict(definition,members=[],revision=1))
            if args.apk: mobile(args,guest,family,member,paths,revoke,nas)
            else: revoke()
            member.call(paths[0]+"/listen","POST",{"autoNext":True},404)
            admin.call(catalog,"PUT",dict(definition,revision=2))
            if args.apk:
                adb=install_emulator_apk(args)
                try:
                    start=member.call(paths[0]+"/play","POST")
                    member.call(paths[0]+"/progress","PUT",{"positionMs":14000,"revision":start["revision"]})
                    run_webview(args,adb,guest.base,family,"android_nas_listening.cjs",extra_args=("single",))
                    until(lambda:member.call(paths[0]+"/play","POST")["finished"],"played to the end with auto-next off",18)
                    session=adb("shell","dumpsys","media_session")
                    assert "PAUSED(2)" in session and "description=第2章.wav" in session
                    print("PASS disabling automatic next pauses on the finished chapter and records its completion",flush=True)
                finally:
                    adb("shell","am","force-stop","dev.readerrs.app")
        recovery=root/"rollback"
        rollback(root/"data"/"reader.sqlite3",recovery/"data")
        with instance(recovery,args.old_image) as (guest,_):
            assert Client(guest.base,key).call(paths[0]+"/play","POST")["positionMs"]==7500
        with instance(recovery,args.image) as (guest,_):
            admin=Client(guest.base,key)
            assert Client(guest.base,new(admin,0)["control"]).call("/nas/listen")["progress"]["positionMs"]==7500
            admin.call("/listen/recover","POST",{"id":grant["recovery"]},404)
            with closing(sqlite3.connect(recovery/"data"/"reader.sqlite3")) as db:
                assert db.execute("pragma user_version").fetchone()==(56,)
                assert db.execute("pragma integrity_check").fetchone()==("ok",)
                assert not db.execute("pragma foreign_key_check").fetchone()
    print("PASS scoped streams and controls, separate accounts, progress replay, cross-device conflict, metadata, migration and downgrade/re-upgrade")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--image",required=True);p.add_argument("--old-image",required=True)
    p.add_argument("--apk",type=Path);p.add_argument("--adb",default="adb");p.add_argument("--serial")
    with tempfile.TemporaryDirectory(prefix="family-nas-listen-") as tmp: exercise(Path(tmp),p.parse_args())
