"""Upgrade an indexed OpenList household and exercise series, audiobooks and personal continuity."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, instance
from openlist import FOLDER, NAME, docker, storage, wav, get_slice

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_88 import rollback


def fixture_files(container):
    cases=[
        ("甲/春潮/第一季","第2集.mp4","video"),("甲/春潮/第一季","第2集.另一版.mp4","video"),
        ("甲/春潮/第一季","第10集.mp4","video"),("甲/春潮/第二季","第一集.mp4","video"),
        ("乙/春潮/Season 1","EP01.mp4","video"),("甲/春潮/第一季","第3集至第4集.mp4","video"),
        ("有声书/江航/Disc 1","第十章.wav","audio"),("有声书/江航/Disc 1","第二章.wav","audio"),
        ("有声书/江航/CD2","第一章.wav","audio")]
    for folder,name,kind in cases:
        dest="/tmp/media/"+folder
        docker("exec",container,"mkdir","-p",dest)
        source="/tmp/media/家庭短片.mp4" if kind=="video" else "/tmp/media/专辑/"+NAME
        docker("exec",container,"cp",source,dest+"/"+name)


def exercise(root,args):
    auth={"name":"馆员","password":secrets.token_urlsafe(18)}
    member={"name":"成员","password":secrets.token_urlsafe(18)}
    video=root/"fixture.mp4"
    subprocess.run([args.ffmpeg,"-hide_banner","-loglevel","error","-f","lavfi","-i",
        "color=c=blue:s=160x96:r=12","-t","8","-c:v","libx264","-pix_fmt","yuv420p","-movflags","+faststart",str(video)],check=True)
    with storage(None,wav(),video.read_bytes()) as (base,token,nas):
        fixture_files(nas)
        with instance(root,args.old_image) as (guest,old):
            code=docker("exec",old,"reader-rs-server","setup-code").decode().strip()
            key=guest.call("/auth/setup","POST",dict(auth,code=code))["token"]
            admin=Client(guest.base,key)
            admin.call("/users","POST",member)
            other=guest.call("/auth/login","POST",member)["token"]
            definition={"name":"家庭存储","base":base,"root":FOLDER,"token":token,"enabled":True}
            library=admin.call("/nas","POST",definition)["id"]
            catalog="/nas/"+library
            assert admin.call(catalog+"/scan","POST")["count"]==212
            old_part=admin.call(catalog+"/files?"+urlencode({"query":"甲/春潮/第一季/第10集.mp4"}))["items"][0]["id"]
            old_play=catalog+"/files/"+old_part
            admin.call(old_play+"/progress","PUT",{"positionMs":2200,"revision":0})
        # The work index must be available on upgrade even if the NAS is offline.
        docker("pause",nas)
        try:
            with instance(root,args.image) as (guest,_):
                admin=Client(guest.base,key)
                shows=admin.call(catalog+"/works?"+urlencode({"query":"春潮"}))["items"]
                assert sorted(x["folder"] for x in shows if x["kind"]=="series")==["乙/春潮","甲/春潮"]
                show=next(x["id"] for x in shows if x["kind"]=="series" and x["folder"]=="甲/春潮")
                title=catalog+"/works/"+show
                detail=admin.call(title)
                assert detail["seasons"]==[1,2] and detail["resume"]["id"]==old_part
                assert [p["episode"] for p in detail["items"]]==[2,2,10,1]
                assert any(x["kind"]=="film" and "至" in x["title"] for x in shows)
        finally:
            docker("unpause",nas)
        with instance(root,args.image) as (guest,_):
            admin,reader=Client(guest.base,key),Client(guest.base,other)
            reader.call(title,status=404)
            assert not reader.call("/library-search?"+urlencode({"q":"春潮","kind":"nasworks"}))["groups"][0]["items"]
            admin.call(catalog,"PUT",dict(definition,members=[member["name"]],revision=1))
            assert len(reader.call(title+"?season=2")["items"])==1
            admin.call(title+"/favorite","PUT",{"on":True},204)
            assert admin.call(catalog+"/works?favorites=true")["items"][0]["id"]==show
            assert not reader.call(catalog+"/works?favorites=true")["items"]
            assert admin.call(catalog+"/works?recent=true")["items"][0]["id"]==show
            assert not reader.call(catalog+"/works?recent=true")["items"]
            volume,=admin.call(catalog+"/works?"+urlencode({"query":"江航"}))["items"]
            audio=catalog+"/works/"+volume["id"]
            part_list=reader.call(audio)["items"]
            assert volume["kind"]=="audiobook" and [x["name"] for x in part_list]==["第二章.wav","第十章.wav","第一章.wav"]
            reader.call(audio+"/audio-kind","PUT",{"kind":"album"},403)
            admin.call(audio+"/audio-kind","PUT",{"kind":"album"},204)
            assert reader.call(audio)["kind"]=="album"
            admin.call(catalog+"/scan","POST")
            assert admin.call(title)["favorite"] and admin.call(audio)["audioKind"]=="album"
            admin.call(audio+"/audio-kind","PUT",{"kind":None},204)
            one,alternative,ten,last=reader.call(title)["items"]
            def media(item):return catalog+"/files/"+item["id"]
            first=reader.call(media(one)+"/play","POST")
            assert first["work"]["next"]["id"]==ten["id"] and first["work"]["previous"] is None
            get_slice(guest.base+first["url"],206,video.read_bytes())
            reader.call(media(one)+"/progress","PUT",{"positionMs":8000,"revision":0,"finished":True})
            assert reader.call(title)["resume"]["id"]==ten["id"]
            reader.call(media(ten)+"/progress","PUT",{"positionMs":8000,"revision":0,"finished":True})
            assert reader.call(title)["resume"]["id"]==last["id"]
            reader.call(media(last)+"/progress","PUT",{"positionMs":8000,"revision":0,"finished":True})
            assert reader.call(title)["replay"] and reader.call(title)["resume"]["id"]==one["id"]
            assert admin.call(title)["resume"]["id"]==ten["id"] and not admin.call(title)["replay"]
            assert admin.call(media(ten)+"/play","POST")["positionMs"]==2200
            assert reader.call(catalog+"/works?recent=true")["items"][0]["id"]==show
            reader.call(media(part_list[0])+"/progress","PUT",{"revision":0,"positionMs":1200})
            recent=reader.call(catalog+"/works?recent=true")["items"]
            assert [x["id"] for x in recent]==[volume["id"],show]
            assert [x["id"] for x in admin.call(catalog+"/works?recent=true")["items"]]==[show]
            assert not reader.call(media(alternative)+"/play","POST")["finished"]
            assert len(reader.call("/library-search?"+urlencode({"q":"春潮","kind":"nasworks"}))["groups"][0]["items"])>=2
            if args.browser:
                with browser_session(guest.base,root,auth["password"]) as run:
                    run(Path(__file__).with_name("nas_works_browser.cjs"))
                print("PASS browser selected a season, auto-advanced across seasons and reopened a favorite",flush=True)
            if args.apk:
                adb=install_emulator_apk(args)
                try:run_webview(args,adb,guest.base,auth,scenario="android_nas_works.cjs")
                finally:adb("shell","am","force-stop","dev.readerrs.app")
                print("PASS installed Android client played chapters in order, advanced automatically and moved back",flush=True)
            # Remove just the fixture's most recently completed part; favorites and playable siblings survive.
            docker("exec",nas,"mv","/tmp/media/甲/春潮/第二季/第一集.mp4","/tmp/media/甲/春潮/第二季/第一集.absent")
            admin.call(catalog+"/scan","POST")
            assert admin.call(title)["favorite"] and len(admin.call(title)["items"])==3
            assert reader.call(title)["resume"]["id"]!=last["id"]
            admin.call(catalog,"PUT",dict(definition,members=[],revision=2))
            reader.call(title,status=404)
            reader.call(media(one)+"/play","POST",status=404)
        restored=root/"rollback"
        rollback(root/"data"/"reader.sqlite3",restored/"data")
        with instance(restored,args.old_image) as (guest,_):
            admin=Client(guest.base,key)
            grant=admin.call(old_play+"/play","POST")
            admin.call(old_play+"/progress","PUT",{"positionMs":4200,"revision":grant["revision"]})
        with instance(restored,args.image) as (guest,_):
            admin=Client(guest.base,key)
            assert admin.call(title)["favorite"] and admin.call(title)["resume"]["id"]==old_part
            assert admin.call(old_play+"/play","POST")["positionMs"]==4200
            with closing(sqlite3.connect(restored/"data"/"reader.sqlite3")) as db:
                assert db.execute("pragma integrity_check").fetchone()==("ok",)
                assert not db.execute("pragma foreign_key_check").fetchone()
    print("PASS upgrade with storage disconnected, numeric order, alternative versions, isolated favorites, completion, category corrections, rescan and downgrade/re-upgrade")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    for arg in ("image","old-image"):p.add_argument("--"+arg,required=True)
    p.add_argument("--ffmpeg",default="ffmpeg");p.add_argument("--browser",action="store_true")
    p.add_argument("--apk",type=Path);p.add_argument("--adb",default="adb");p.add_argument("--serial")
    with tempfile.TemporaryDirectory(prefix="family-works-") as tmp:exercise(Path(tmp),p.parse_args())
