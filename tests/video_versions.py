"""Test personal film/series favorites and shared edition groups against isolated media and accounts."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hashlib
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from threading import Barrier
from urllib.parse import urlencode

from android_session import install_emulator_apk,run_webview
from browser_session import browser_session
from notebook import Client,instance
from originals import scan_video
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_75 import rollback


def video(ffmpeg,path,duration):
    path.parent.mkdir(parents=True,exist_ok=True)
    subprocess.run([ffmpeg,"-nostdin","-v","error","-f","lavfi","-i",f"testsrc2=size=160x90:rate=12:duration={duration}",
                    "-c:v","libx264","-threads","1",str(path)],check=True,timeout=40)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def put(who,id_,title,entries,expected,status=200):
    return who.call("/video-versions/"+id_,"PUT",dict(title=title,members=[dict(video=v,label=n) for v,n in entries],expected=expected),status)


def star(who,scope,id_,on,rev=None,status=204):
    return who.call("/video-favorites","PUT",dict(scope=scope,id=id_,on=on,revision=rev),status)


def one(who,id_):
    return who.call("/videos?"+urlencode(dict(id=id_)))[0]


def hits(user,q):
    return user.call("/library-search?"+urlencode(dict(kind="videos",q=q)))["groups"][0]["items"]


def run(args,base):
    root=base/"library";root.mkdir()
    films=root/"videos"
    a,b,c,d=[video(args.ffmpeg,films/(name+".mp4"),index+6) for index,name in enumerate(("甲片","乙片","丙片","丁片"))]
    def episode(number):
        path=films/"星海记"/f"星海记.S01E{number:02}.mp4"
        id_=video(args.ffmpeg,path,10+number)
        path.with_suffix(".nfo").write_text(f"<episodedetails><showtitle>星海记</showtitle><title>渡口{number}</title><season>1</season><episode>{number}</episode></episodedetails>",encoding="utf8")
        return id_
    ep=episode(1)
    login=dict(name="馆员",password=secrets.token_urlsafe(24))
    member=dict(name="观众",password=secrets.token_urlsafe(24))
    with instance(root,args.old_image,videos=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",member)
        reader=Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        scan_video(admin)
        admin.call("/videos/"+a+"/progress","PUT",dict(positionMs=1800,durationMs=6000,revision=0))
        reader.call("/videos/"+b+"/progress","PUT",dict(positionMs=2300,durationMs=7000,revision=0))
    alpha,beta=secrets.token_hex(16),secrets.token_hex(16)
    pair=[(a,"院线版"),(b,"导演版")]
    with instance(root,args.image,videos=True) as (guest,_):
        admin.base=reader.base=guest.base
        assert one(admin,a)["originalPath"]=="甲片.mp4" and "originalPath" not in one(reader,a)
        put(guest,alpha,"星港典藏",pair,{},401)
        put(reader,alpha,"星港典藏",pair,{},403)
        put(admin,alpha,"星港典藏",[pair[0],pair[0]],{},400)
        star(guest,"video",a,True,status=401)
        star(reader,"video",b,True)
        assert one(reader,b)["favorite"] and not one(admin,b)["favorite"]
        series=one(admin,ep)["series"]["id"]
        star(reader,"series",series,True)
        second=episode(2);scan_video(admin)
        assert one(reader,second)["series"]["favorite"] and not one(admin,second)["series"]["favorite"]
        assert not one(reader,ep)["favorite"]
        other_device=Client(guest.base,guest.call("/auth/login","POST",login)["token"])
        race=secrets.token_hex(16)
        race_pair=[(c,"甲"),(d,"乙")]
        put(admin,race,"并行编辑",race_pair,{})
        together=Barrier(2)
        def rename(session,title):
            together.wait(timeout=10)
            try:
                result=put(session,race,title,race_pair,{race:1})
            except AssertionError as conflict:
                assert conflict.args[0]==("/video-versions/"+race,409,200)
                return None
            assert result["revision"]==2
            return title
        with ThreadPoolExecutor(max_workers=2) as threads:
            titles=list(threads.map(rename,[admin,other_device],["改名一","改名二"]))
        assert titles.count(None)==1
        assert one(admin,c)["versionGroup"]["title"]==next(t for t in titles if t)
        put(admin,race,"",[],{race:2})
        assert put(admin,alpha,"星港典藏",pair,{})["revision"]==1
        assert put(admin,alpha,"星港典藏",pair,{})["revision"]==1
        assert hits(admin,"星港典藏")[0]["id"]==a and hits(reader,"星港典藏")[0]["id"]==b
        assert [h["id"] for h in hits(reader,"星港 导演")]==[b]
        assert put(admin,beta,"第二组",[(c,"甲"),(d,"乙")],{})["revision"]==1
        three=pair+[(c,"修复版")]
        put(admin,alpha,"星港典藏",three,{alpha:1},409)
        assert one(admin,c)["versionGroup"]["id"]==beta
        assert put(admin,alpha,"星港典藏",three,{alpha:1,beta:1})["revision"]==2
        assert not one(admin,d).get("versionGroup")
        put(admin,alpha,"过期改名",pair,{alpha:1},409)
        # A later scan can rename or lose one file without changing favorites, groups or progress.
        (films/"甲片.mp4").rename(films/"甲片.tmp")
        scan_video(admin)
        assert not one(admin,a)["available"] and one(admin,a)["versionGroup"]["id"]==alpha
        assert len(hits(admin,"星港典藏"))==1 and hits(admin,"星港典藏")[0]["id"]!=a
        (films/"甲片.tmp").rename(films/"甲片.mp4");scan_video(admin)
        assert one(admin,a)["progress"]["positionMs"]==1800 and one(reader,b)["progress"]["positionMs"]==2300
        star(admin,"group",alpha,True,1,409)
        star(admin,"group",alpha,True,2)
        assert one(admin,a)["favorite"] and not one(admin,b)["favorite"]
        star(admin,"group",alpha,False,2)
        assert not one(admin,a)["favorite"] and one(reader,b)["favorite"]
        put(admin,alpha,"",[],{alpha:2});put(admin,alpha,"",[],{alpha:2})
        assert all(not one(admin,v).get("versionGroup") for v in (a,b,c,d))
        assert one(reader,b)["favorite"]
        print("PASS account isolation, incoming series episodes, admin-only grouping, atomic cross-group moves, stale and duplicate writes, search, rescan and dissolution",flush=True)
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as check:
                assert "split" in check(Path(__file__).with_name("video_versions_browser.cjs")).split("### Ran Playwright code")[0]
            assert not one(admin,a).get("versionGroup") and not one(admin,b).get("versionGroup")
            assert 3100<=one(admin,b)["progress"]["positionMs"]<=3900
            assert one(reader,b)["progress"]["positionMs"]==2300
            print("PASS Edge created, labeled, played and switched versions, filtered favorites and dissolved the group",flush=True)
        put(admin,alpha,"星港典藏",pair,{})
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,login,scenario="android_video_versions.cjs")
                assert one(admin,a)["favorite"]
                print("PASS Android installed app favorited a grouped film and played its alternate version",flush=True)
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
        assert all(hashlib.sha256((films/(name+".mp4")).read_bytes()).hexdigest()==id_ for name,id_ in zip(("甲片","乙片","丙片","丁片"),(a,b,c,d)))
    copy=base/"rollback"
    rollback(root/"data"/"reader.sqlite3",copy/"data")
    shutil.copytree(films,copy/"videos")
    subprocess.run(["docker","run","--rm","--network","none","--user","0","--entrypoint","chown","--mount",
        f"type=bind,source={(copy/'data').resolve()},target=/db",args.image,"-R","10001:10001","/db"],check=True)
    with instance(copy,args.old_image,videos=True) as (guest,_):
        reader.base=guest.base
        assert one(reader,b)["progress"]["positionMs"]==2300
    with instance(copy,args.image,videos=True) as (guest,_):
        admin.base=reader.base=guest.base
        assert one(reader,b)["favorite"] and one(admin,a)["versionGroup"]["id"]==alpha
        assert hits(reader,"星港典藏")[0]["id"]==b
    with closing(sqlite3.connect(copy/"data"/"reader.sqlite3")) as db:
        assert db.execute("PRAGMA integrity_check").fetchall()==[("ok",)] and not db.execute("PRAGMA foreign_key_check").fetchone()
    print("PASS downgrade and re-upgrade, durable favorites, group membership and per-account playback positions",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-editions-video-") as tmp:
        run(parser.parse_args(),Path(tmp))
