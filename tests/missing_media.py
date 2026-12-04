"""Scan disposable volumes, archive missing originals, then find their retained records again."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from audio_uploads import sample
from browser_session import browser_session
from notebook import Client,instance
from originals import files,modify,job,scan_video
from video_versions import put,star

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_76 import rollback


def missing(admin,**query):
    return admin.call("/missing-media?"+urlencode(query))


def change(who,items,on=True,status=204):
    return who.call("/missing-media","PUT",{"items":[{"id":i,"kind":k} for k,i in items],"archived":on},status)


def scans(admin):
    scan_video(admin)
    for kind in ("music","audiobooks"):
        admin.call("/"+kind+"/scan","POST")


def exercise(args,base):
    room=base/"active"
    room.mkdir()
    for kind in ("videos","music","audiobooks"):
        (room/kind/"甲").mkdir(parents=True)
    videos=room/"videos"/"甲"
    raw=b"\x00\x00\x00\x18ftypisom"+bytes(range(128))
    for i,name in enumerate(["桥","桥长版","旧记录","回收样片"]+[f"样片{n:02}" for n in range(43)]):
        (videos/(name+".mp4")).write_bytes(raw+bytes([i]))
    shutil.copyfile(videos/"桥.mp4",videos/"复本.mp4")
    for kind in ("music","audiobooks"):
        (room/kind/"甲"/"渡口.wav").write_bytes(sample(3))
    login={"name":"馆员","password":secrets.token_urlsafe(20)}
    member={"name":"听众","password":secrets.token_urlsafe(20)}
    with instance(room,args.old_image,audio=True,videos=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",member)
        user=Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        scans(admin)
        catalog=files(admin,"videos")
        first=catalog["甲/桥.mp4"]["id"]
        other=catalog["甲/桥长版.mp4"]["id"]
        legacy=catalog["甲/旧记录.mp4"]["id"]
        group=secrets.token_hex(16)
        put(admin,group,"两版",[(first,"一"),(other,"二")],{})
        star(user,"video",first,True)
        user.call("/videos/"+first+"/progress","PUT",dict(revision=0,positionMs=1100,durationMs=3000))
        song=files(admin,"music")["甲/渡口.wav"]["id"]
        chapter=files(admin,"audiobooks")["甲/渡口.wav"]["id"]
        user.call("/music/lists/favorites","PUT",dict(op="add",track=song,revision=0))
        audio=user.call("/audiobooks")["books"][0]["id"]
        album=user.call("/music/albums")["albums"][0]["id"]
        for target,track in [("/audiobooks/"+audio+"/play",chapter),("/music/albums/"+album+"/play",song)]:
            control=Client(guest.base,user.call(target,"POST")["control"])
            control.call("/listen","PUT",dict(chapter=track,positionMs=1200,durationMs=3000,revision=0))
        (videos/"旧记录.mp4").rename(videos/"旧记录.off")
        scan_video(admin)
    refs=[("videos",first),("music",song),("audiobooks",chapter)]
    with instance(room,args.image,audio=True,videos=True) as (guest,_):
        admin.base=user.base=guest.base
        guest.call("/missing-media",status=401)
        user.call("/missing-media",status=403)
        change(user,refs,status=403)
        change(guest,refs,status=401)
        old=missing(admin)["items"]
        assert len(old)==1 and old[0]["id"]==legacy and old[0]["path"]==""
        (videos/"桥.mp4").rename(videos/"桥.off")
        scan_video(admin)
        assert not any(r["id"]==first for r in missing(admin)["items"])
        (videos/"复本.mp4").rename(videos/"复本.off")
        for path in videos.glob("样片*.mp4"):
            path.rename(path.with_suffix(".off"))
        for kind in ("music","audiobooks"):
            (room/kind/"甲"/"渡口.wav").rename(room/kind/"甲"/"渡口.off")
        scans(admin)
        trash=modify(admin,"videos",catalog["甲/回收样片.mp4"],"trash")["id"]
        found=missing(admin,kind="videos",q="回收样片")["items"]
        assert len(found)==1 and found[0]["trashed"]
        page=missing(admin)
        tail=missing(admin,after=page["next"])
        assert len(page["items"])==40 and not tail["next"]
        rows=page["items"]+tail["items"]
        assert len(rows)==48 and len({(r["kind"],r["id"]) for r in rows})==48
        assert next(r for r in rows if r["id"]==first)["path"]=="甲/复本.mp4"
        assert len(missing(admin,q="甲/渡口")["items"])==2
        # An available member within a batch makes every edit fail atomically.
        change(admin,refs+[("videos",other)],status=409)
        assert not missing(admin,archived="true")["items"]
        if args.browser:
            with browser_session(guest.base,room,login["password"]) as check:
                assert "restored" in check(Path(__file__).with_name("missing_media_browser.cjs"))
        change(admin,refs)
        change(admin,refs)
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,login,scenario="android_missing_media.cjs")
                assert missing(admin,kind="music")["items"][0]["id"]==song
                change(admin,[("music",song)])
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
            print("PASS installed Android app restored an archived music record",flush=True)
        assert {r["id"] for r in missing(admin,archived="true")["items"]}=={first,song,chapter}
        assert not user.call("/videos?id="+first)
        assert {v["id"] for v in admin.call("/videos?group="+group)}=={first,other}
        assert not user.call("/audiobooks")["books"] and not user.call("/music/albums")["albums"]
        assert not user.call("/music/lists/favorites")["tracks"][0]["available"]
        change(admin,[("videos",catalog["甲/回收样片.mp4"]["id"])])
        job(admin,trash,"restore")
        assert not missing(admin,archived="true",q="回收样片")["items"]
    copy=base/"rollback"
    rollback(room/"data"/"reader.sqlite3",copy/"data")
    for kind in ("videos","music","audiobooks"):
        shutil.copytree(room/kind,copy/kind)
    subprocess.run(["docker","run","--rm","--network","none","--user","0","--entrypoint","chown","--mount",
        f"type=bind,source={(copy/'data').resolve()},target=/db",args.image,"-R","10001:10001","/db"],check=True)
    with instance(copy,args.old_image,audio=True,videos=True) as (guest,_):
        user.base=guest.base
        assert user.call("/videos?id="+first)[0]["progress"]["positionMs"]==1100
    with instance(copy,args.image,audio=True,videos=True) as (guest,_):
        admin.base=user.base=guest.base
        assert len(missing(admin,archived="true")["items"])==3
        for kind in ("music","audiobooks"):
            (copy/kind/"甲"/"渡口.off").rename(copy/kind/"甲"/"渡口.wav")
        (copy/"videos"/"甲"/"桥.off").rename(copy/"videos"/"甲"/"归来.mp4")
        scans(admin)
        assert missing(admin,archived="true")["items"]==[]
        video=user.call("/videos?id="+first)[0]
        assert video["available"] and video["favorite"] and video["versionGroup"]["id"]==group and video["progress"]["positionMs"]==1100
        assert user.call("/music/lists/favorites")["tracks"][0]["available"]
        assert user.call("/music/albums")["albums"][0]["positionMs"]==1200
        assert user.call("/audiobooks")["books"][0]["positionMs"]==1200
        (copy/"videos"/"甲"/"归来.mp4").rename(copy/"videos"/"甲"/"归来.off")
        scan_video(admin)
        assert missing(admin,q="甲/归来")["items"][0]["id"]==first
    with closing(sqlite3.connect(copy/"data"/"reader.sqlite3")) as db:
        assert db.execute("pragma integrity_check").fetchall()==[("ok",)] and not db.execute("pragma foreign_key_check").fetchone()
    print("PASS missing media across three libraries, later recovery, account permissions, duplicates, legacy entries, paging, batch conflicts, trash, personal records and release rollback/re-upgrade",flush=True)
    if args.browser:
        print("PASS mobile-width Edge admin archived and restored an actual missing song",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-missing-") as directory:
        exercise(parser.parse_args(),Path(directory))
