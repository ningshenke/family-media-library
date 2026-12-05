"""Exercise metadata-driven NAS grouping across an upgrade, rescans and real players."""
import argparse
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
from urllib.parse import urlencode
from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from nas_activity import summary
from notebook import Client, instance
from openlist import FOLDER, docker, storage, wav


def exercise(root,args):
    video=root/"clip.mp4"
    subprocess.run([args.ffmpeg,"-hide_banner","-loglevel","error","-f","lavfi","-i","color=c=blue:s=160x96:r=12",
                    "-t","8","-c:v","libx264","-pix_fmt","yuv420p","-movflags","+faststart",str(video)],check=True)
    manager=dict(name="馆员",password=secrets.token_urlsafe(20))
    user=dict(name="成员",password=secrets.token_urlsafe(20))
    with storage(None,wav(),video.read_bytes()) as (base,token,nas):
        home="/tmp/media/"
        def clip(path):
            docker("exec",nas,"mkdir","-p",home+path.rsplit("/",1)[0])
            docker("exec",nas,"cp",home+"家庭短片.mp4",home+path)
        def write(path,body):
            docker("exec","-i",nas,"tee",home+path,data=body.encode())
        for path in ["渡口/第一季/EP02.mp4","渡口/秋航/EP01.mp4","渡口/秋航/EP01.另一版.mp4","渡口/秋航/片段乙.mp4",
                     "渡口/秋航/第3集至第4集.mp4","渡口/秋航/EP07.mp4","渡口/秋航/双集.mp4","渡口/秋航/花絮.mp4","南岸/迷雾/孤舟.mp4"]:
            clip(path)
        def set_season(n):
            write("渡口/秋航/season.nfo",f"<season><title>秋航</title><seasonnumber>{n}</seasonnumber></season>")
        write("渡口/tvshow.nfo","<tvshow><title>江岸故事</title></tvshow>")
        set_season(2)
        write("渡口/秋航/片段乙.nfo","<episodedetails><title>渡轮靠岸</title><episode>2</episode><showtitle>江岸故事</showtitle></episodedetails>")
        write("渡口/秋航/EP07.nfo","<movie><title>幕后访谈</title></movie>")
        write("渡口/秋航/双集.nfo","<episodedetails><season>2</season><episode>4</episode><episode>5</episode></episodedetails>")
        write("渡口/秋航/花絮.nfo","<broken>")
        write("南岸/tvshow.nfo","<tvshow><title>南岸故事</title></tvshow>")
        write("南岸/迷雾/孤舟.nfo","<episodedetails><title>另一条河</title><season>0</season><episode>3</episode></episodedetails>")
        with instance(root,args.old_image) as (guest,box):
            code=docker("exec",box,"reader-rs-server","setup-code").decode().strip()
            key=guest.call("/auth/setup","POST",dict(manager,code=code))["token"]
            admin=Client(guest.base,key)
            admin.call("/users","POST",user)
            memberkey=guest.call("/auth/login","POST",user)["token"]
            member=Client(guest.base,memberkey)
            cfg=dict(name="家庭片库",base=base,root=FOLDER,enabled=True,members=["成员"])
            catalog="/nas/"+admin.call("/nas","POST",dict(cfg,token=token))["id"]
            scan=catalog+"/scan"
            count=admin.call(scan,"POST")["count"]
            def works(client,query):
                return client.call(catalog+"/works?"+urlencode(dict(query=query)))["items"]
            show=works(member,"江岸故事")[0]
            work=catalog+"/works/"+show["id"]
            old=works(member,"片段乙")[0]
            assert old["kind"]=="film" and len(member.call(work)["items"])==1
            old_work=catalog+"/works/"+old["id"]
            file=catalog+"/files/"+member.call(old_work)["resume"]["id"]
            member.call(old_work+"/favorite","PUT",dict(on=True),204)
            member.call(file+"/progress","PUT",dict(positionMs=2500,revision=0))
            identity=member.call("/offline/identity")
            now=int(time.time()*1000)-20000
            interval=dict(kind="video",work="nas/"+old["id"],start=now,end=now+1800)
            owner=f'{identity["instance"]}/{identity["account"]}'
            assert member.call("/me/activity","PUT",dict(owner=owner,entries=[interval]))["unavailable"]==0
        with instance(root,args.image) as (guest,_):
            admin,member=Client(guest.base,key),Client(guest.base,memberkey)
            scan_report=admin.call(scan,"POST")
            assert scan_report["count"]==count and scan_report["invalidItemNfo"]==1,scan_report
            group=member.call(work)
            assert group["favorite"] and not admin.call(work)["favorite"]
            assert group["seasons"]==[1,2] and group["directoryInfo"]["seasonNames"]=={"2":"秋航"},group
            parts=group["items"]
            assert [(p["season"],p["episode"]) for p in parts]==[(1,2),(2,1),(2,1),(2,2)]
            part=parts[-1]
            assert part["title"]=="渡轮靠岸" and file.endswith(part["id"]) and group["resume"]["id"]==part["id"] and group["resume"]["title"]=="渡轮靠岸"
            assert member.call(file+"/play","POST")["positionMs"]==2500
            assert member.call(catalog+"/files/"+parts[1]["id"]+"/neighbors")["next"]["id"]==part["id"]
            assert works(member,"第3集至第4集")[0]["kind"]==works(member,"EP07")[0]["kind"]==works(member,"双集")[0]["kind"]=="film"
            special=member.call(catalog+"/works/"+works(member,"南岸故事")[0]["id"])
            assert special["seasons"]==[0] and special["items"][0]["episode"]==3 and special["items"][0]["title"]=="另一条河"
            def search(client,q):
                return client.call("/library-search?"+urlencode(dict(q=q,kind="nas")))["groups"][0]["items"]
            assert [h["id"] for h in search(member,"江岸故事 渡轮靠岸 S02E02")]==[part["id"]]
            assert search(member,"片段乙")[0]["title"]=="渡轮靠岸"
            history=summary(member,[now,now+2000],["video"])
            assert history["buckets"]==[1800] and "片段乙" in str(history["works"])
            member.call(work+"/favorite","PUT",dict(on=False),204)
            admin.call(scan,"POST")
            assert not member.call(work)["favorite"]
            member.call(work+"/favorite","PUT",dict(on=True),204)
            print("PASS upgraded file favorites and resume; canonical series and specials; multi-episode and movie isolation; scoped search, next episode and historical time",flush=True)
            if args.browser:
                with browser_session(guest.base,root,manager["password"]) as run:
                    run(Path(__file__).with_name("nas_season_index_browser.cjs"))
                print("PASS browser selected the custom season and played the named episode",flush=True)
            if args.apk:
                adb=install_emulator_apk(args)
                run_webview(args,adb,guest.base,user,"android_nas_season_index.cjs")
            # A stat-visible but temporarily unreadable new season sidecar must not split a known series.
            write("渡口/秋航/season.nfo","<season><title>冬航特辑</title><seasonnumber>4</seasonnumber></season>")
            path=home+"渡口/秋航/season.nfo"
            docker("exec",nas,"chmod","000",path)
            try:
                outcome=admin.call(scan,"POST")
                assert outcome["pendingNfo"]>=1,outcome
                assert member.call(work)["seasons"]==[1,2] and member.call(work)["favorite"]
            finally:
                docker("exec",nas,"chmod","644",path)
            admin.call(scan,"POST")
            group=member.call(work)
            assert group["seasons"]==[1,4] and group["directoryInfo"]["seasonNames"]=={"4":"冬航特辑"}
            write("渡口/tvshow.nfo","<tvshow><title>江岸故事修订版</title></tvshow>")
            admin.call(scan,"POST")
            assert member.call(work)["title"]=="江岸故事修订版" and member.call(work)["items"][-1]["id"]==part["id"]
            # When the whole virtual series disappears, its favorite follows the surviving file.
            special_work=catalog+"/works/"+special["id"]
            member.call(special_work+"/favorite","PUT",dict(on=True),204)
            docker("exec",nas,"mv",home+"南岸/迷雾/孤舟.nfo",home+"南岸/迷雾/孤舟.old")
            admin.call(scan,"POST")
            restored=works(member,"孤舟")[0]
            assert restored["kind"]=="film" and restored["favorite"] and not works(admin,"孤舟")[0]["favorite"]
            member.call(catalog+"/works/"+restored["id"]+"/favorite","PUT",dict(on=False),204)
            docker("exec",nas,"mv",home+"南岸/迷雾/孤舟.old",home+"南岸/迷雾/孤舟.nfo")
            admin.call(scan,"POST")
            assert not member.call(special_work)["favorite"]
            admin.call(catalog,"PUT",dict(cfg,members=[],revision=1))
            member.call(work,status=404)
            assert not search(member,"渡轮靠岸") and "片段乙" not in str(summary(member,[now,now+2000],["video"])["works"])
        with instance(root,args.image) as (guest,_):
            assert Client(guest.base,key).call(work)["seasons"]==[1,4]
        # Both releases read the same SQLite schema and the committed index without the NAS online.
        docker("pause",nas)
        try:
            with instance(root,args.old_image) as (guest,_):
                d=Client(guest.base,key).call(work)
                assert d["seasons"]==[1,4] and d["title"]=="江岸故事修订版"
        finally:
            docker("unpause",nas)
        print("PASS interrupted metadata, corrected season, changed title, favorite through split and rejoin, revoked access, restart and previous-image readback",flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--serial")
    with tempfile.TemporaryDirectory(prefix="family-nas-seasons-") as tmp:
        exercise(Path(tmp),parser.parse_args())
