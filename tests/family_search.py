"""Search the authenticated catalog with synthetic books, episodes, music and narrated chapters."""
import argparse
from contextlib import closing
import hashlib
from pathlib import Path
import secrets
import sqlite3
import subprocess
import tempfile
import time
from urllib.parse import urlencode

from android_session import install_emulator_apk,run_webview
from audio_uploads import sample
from browser_session import browser_session
from notebook import Client,instance
from originals import scan_video


def find(user,text,kind=None,offset=0):
    params=dict(q=text,offset=offset)
    if kind:params["kind"]=kind
    return {g["kind"]:g for g in user.call("/library-search?"+urlencode(params))["groups"]}


def fixture(root,ffmpeg):
    for kind in ("books","videos","music","audiobooks"):
        (root/kind).mkdir()
    books=root/"books"
    for name in ["三体","副本测试","三体私藏","100%_手册"]+[f"三体补篇{i:02}" for i in range(16)]:
        (books/(name+".txt")).write_text(name+"\n宇宙边缘的观察记录。",encoding="utf8")
    (books/"三体另一处.txt").write_bytes((books/"三体.txt").read_bytes())
    audio=root/"audiobooks"/"三体广播剧"
    audio.mkdir()
    for n in (1,2):
        (audio/f"第{n}章 星舰.wav").write_bytes(sample(n*9,32000))
    def generate(*args):
        subprocess.run([ffmpeg,"-nostdin","-v","error",*map(str,args)],check=True,timeout=40)
    generate("-f","lavfi","-i","sine=frequency=660:duration=5","-metadata","title=三体序曲",
        "-metadata","album=星海唱片","-metadata","artist=星海合奏","-c:a","flac",root/"music"/"序曲.flac")
    videos=root/"videos"/"三体"
    videos.mkdir()
    for n in (1,2):
        name=f"三体.S01E{n:02}"
        generate("-f","lavfi","-i",f"testsrc2=size=160x90:rate=10:duration={3+n}","-c:v","libx264","-threads","1",videos/(name+".mp4"))
        (videos/(name+".nfo")).write_text(f"<episodedetails><title>星门{n}</title><showtitle>三体</showtitle><season>1</season><episode>{n}</episode></episodedetails>",encoding="utf8")
    return {p.stem:hashlib.sha256(p.read_bytes()).hexdigest() for p in books.glob("*.txt")}


def run(args,root):
    ids=fixture(root,args.ffmpeg)
    login=dict(name="馆员",password=secrets.token_urlsafe(24))
    member=dict(name="读者",password=secrets.token_urlsafe(24))
    with instance(root,args.old_image,audio=True,videos=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",member)
        reader=Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        admin.call("/books/scan","POST")
        scan_video(admin)
        for kind in ("music","audiobooks"):admin.call("/"+kind+"/scan","POST")
        admin.call("/books/"+ids["三体"]+"/metadata","PATCH",dict(revision=0,changes=dict(author="家庭作者",tags=["星际主题"])))
        admin.call("/books/"+ids["三体"]+"/progress","PUT",dict(page=0,offset=4,revision=0))
        episodes=admin.call("/videos")
        assert len(episodes)==2 and all(v.get("series") for v in episodes)
        second=next(v for v in episodes if v["series"]["episode"]==2)
        admin.call("/videos/"+second["id"]+"/progress","PUT",dict(positionMs=1200,durationMs=5000,revision=0))
    # Represent a private local acquisition in the 0.74 fixture, then boot 0.75 on that same database.
    old=root/"books"/"三体私藏.txt"
    rel=".reader-acquired/"+ids["三体私藏"]+".txt"
    new=root/"books"/rel
    new.parent.mkdir(exist_ok=True)
    old.rename(new)
    with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("UPDATE locations SET path=? WHERE path=?",(rel,old.name))
        db.execute("INSERT INTO opds_owners SELECT ?,id FROM users WHERE name=?",(ids["三体私藏"],member["name"]))
        db.commit()
    with instance(root,args.image,audio=True,videos=True) as (guest,_):
        admin.base=reader.base=guest.base
        guest.call("/library-search?q=abc",status=401)
        admin.call("/library-search?q=%20",status=400)
        admin.call("/library-search?q=x&offset=12",status=400)
        broad=find(admin,"三体")
        assert set(broad)=={"books","videos","music","audiobooks"} and all(g["items"] for g in broad.values())
        first=broad["books"]; assert first["items"][0]["id"]==ids["三体"] and first["next"]==12
        items=first["items"]+find(admin,"三体","books",first["next"])["books"]["items"]
        assert len({r["id"] for r in items})==len(items)==17
        assert not find(admin,"三体私藏")["books"]["items"]
        assert find(reader,"三体私藏")["books"]["items"][0]["id"]==ids["三体私藏"]
        assert find(admin,"家庭作者 星际主题","books")["books"]["items"][0]["id"]==ids["三体"]
        assert len(find(admin,"%_","books")["books"]["items"])==1
        show,=broad["videos"]["items"]
        assert (show["type"],show["title"],show["id"])==("series","三体",second["id"])
        assert find(reader,"三体","videos")["videos"]["items"][0]["id"]!=second["id"]
        ep,=find(admin,"三体 s01e02","videos")["videos"]["items"]
        assert ep["type"]=="episode" and "第2集" in ep["detail"] and ep["id"]==second["id"]
        track,=find(admin,"星海合奏 序曲","music")["music"]["items"]
        assert track["title"]=="三体序曲" and track["parent"]
        chapter,=find(admin,"广播剧 第2章","audiobooks")["audiobooks"]["items"]
        grant=admin.call("/audiobooks/"+chapter["parent"]+"/play","POST",dict(track=chapter["id"]))
        plan=Client(guest.base,grant["control"]).call("/listen")
        assert plan["playFrom"]["chapter"]==chapter["id"]
        admin.call("/audiobooks/"+chapter["parent"]+"/play","POST",dict(track=track["id"]),404)
        print("PASS four groups, exact ordering and pagination, private OPDS ownership, author/tag/artist, series resume per user and selected audio chapter",flush=True)
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as check:
                assert "opened" in check(Path(__file__).with_name("family_search_browser.cjs"))
            print("PASS narrow Edge search, more results, reader, episode, music and audiobook players, return to the original query",flush=True)
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,login,scenario="android_family_search.cjs")
                for _ in range(45):
                    media=adb("shell","dumpsys","media_session")
                    if "PLAYING(3)" in media and any("第2章 星舰" in line and "description=" in line for line in media.splitlines()):
                        break
                    time.sleep(.2)
                else:
                    raise AssertionError("Requested audiobook chapter did not play in the native media session")
                print("PASS Android searched four catalogs, read a book, returned with system Back and played the selected chapter in its native media session",flush=True)
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
        # The catalog reflects normal edits, later scans and unavailable media without a separate reindex.
        (root/"audiobooks"/"三体广播剧"/"第2章 星舰.wav").unlink()
        admin.call("/audiobooks/scan","POST")
        assert not find(admin,"广播剧 第2章","audiobooks")["audiobooks"]["items"]
        admin.call("/books/"+ids["三体"]+"/metadata","PATCH",dict(revision=1,changes=dict(title="改名星图")))
        assert find(admin,"改名星图","books")["books"]["items"][0]["id"]==ids["三体"]
    with instance(root,args.old_image,audio=True,videos=True) as (guest,_):
        admin.base=guest.base
        assert admin.call("/books/"+ids["三体"])["title"]=="改名星图"
    print("PASS fresh metadata and availability, same-schema return to 0.74",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-catalog-") as tmp:
        run(parser.parse_args(),Path(tmp))
