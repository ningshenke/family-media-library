"""Exercise codec selection, real decoded playback, ranges and database rollback on synthetic films."""
import argparse
from contextlib import closing
import hashlib
import re
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from urllib.request import Request
from urllib.error import HTTPError

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, HTTP, instance
from originals import scan_video

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_73 import rollback


def fixtures(ffmpeg, directory):
    directory.mkdir()
    def make(name, codec, audio=(), extra=()):
        cmd=[ffmpeg,"-nostdin","-v","error","-f","lavfi","-i","testsrc2=size=192x108:rate=24:duration=8"]
        for hz in audio:
            cmd+=["-f","lavfi","-i",f"sine=frequency={hz}:duration=8"]
        cmd+=["-map","0:v"]
        for i in range(len(audio)): cmd+=["-map",str(i+1)+":a"]
        cmd+=["-c:v",codec,"-threads","1",*extra]
        if audio: cmd+=["-c:a","aac"]
        subprocess.run([*cmd,str(directory/name)],check=True,timeout=90)
    make("原片.mp4","libx264")
    make("兼容影片.mkv","mpeg4",[330,660])
    make("旧编码.mp4","jpeg2000")
    make("高清影片.mkv","libx265",[440],["-pix_fmt","yuv420p10le","-x265-params","log-level=error:pools=none:frame-threads=1"])
    make("转封装.mkv","libx264",[440])
    make("网络封装.webm","libvpx-vp9",extra=["-deadline","realtime"])


def check_stream(user,grant,ffmpeg,out,codec,frequency=None):
    url=user.base+grant["src"]
    with HTTP.open(url,timeout=20) as r:
        assert r.headers["Content-Type"]=="video/mp4"
        etag=r.headers["ETag"]
        out.write_bytes(r.read())
    with HTTP.open(Request(url,headers={"Range":"bytes=99-163","If-Range":etag})) as r:
        assert r.status==206 and r.read()==out.read_bytes()[99:164]
    check=subprocess.run([ffmpeg,"-nostdin","-hide_banner","-i",str(out),"-f","null","-"],
                         capture_output=True,timeout=40,check=True)
    info=check.stderr.decode(errors="replace")
    assert re.search(r"Video: "+codec+r"\b",info) and "00:00:08." in info,info[-1200:]
    if frequency:
        import array
        pcm=subprocess.check_output([ffmpeg,"-v","error","-ss","3","-i",str(out),"-t","1","-vn","-ac","1","-ar","8000","-f","s16le","-"])
        samples=array.array("h",pcm)
        hz=sum(a<=0<b for a,b in zip(samples,samples[1:]))
        assert abs(hz-frequency)<5,(hz,frequency)
    return etag


def run(args,base):
    root=base/"source"
    root.mkdir()
    films=root/"videos"
    fixtures(args.ffmpeg,films)
    originals={f.name:hashlib.sha256(f.read_bytes()).hexdigest() for f in films.iterdir()}
    login=dict(name="馆员",password=secrets.token_urlsafe(24))
    with instance(root,args.old_image,videos=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        scan_video(admin)
        movie="/videos/"+originals["兼容影片.mkv"]
        admin.call(movie+"/progress","PUT",dict(positionMs=2100,durationMs=8000,revision=0))
    with instance(root,args.image,videos=True) as (guest,_):
        admin.base=guest.base
        lookup=lambda name:"/videos/"+originals[name]
        start=lambda name,query="":admin.call(lookup(name)+"/play"+query,"POST")
        guest.call(movie+"/play?compatible=true","POST",status=401)
        direct=start("原片.mp4")
        assert direct["mode"]=="direct"
        with HTTP.open(guest.base+direct["src"]) as r:
            assert r.read()==(films/"原片.mp4").read_bytes()
        assert start("转封装.mkv")["mode"]=="remux"
        out=base/"converted.mp4"
        grant=start("兼容影片.mkv")
        assert grant["mode"]=="video-transcode" and grant["progress"]["positionMs"]==2100,grant["mode"]
        etag=check_stream(admin,grant,args.ffmpeg,out,"h264",330)
        tracks=grant["audio"]["tracks"]
        assert len(tracks)==2
        custom=admin.call(movie+"/audio-choice?compatible=true","PUT",dict(revision=0,track=tracks[1]["index"]))
        assert custom["mode"]=="video-transcode" and custom["progress"]["positionMs"]==2100
        assert check_stream(admin,custom,args.ffmpeg,out,"h264",660)!=etag
        chosen=start("兼容影片.mkv")
        assert chosen["audio"]["selected"]==tracks[1]["index"]
        hevc=start("高清影片.mkv","?copy=hevc")
        assert hevc["mode"]=="remux"
        check_stream(admin,hevc,args.ffmpeg,out,"hevc")
        h264=start("高清影片.mkv")
        assert h264["mode"]=="video-transcode"
        check_stream(admin,h264,args.ffmpeg,out,"h264",440)
        for name in ("旧编码.mp4","网络封装.webm"):
            assert start(name)["mode"]=="direct"
            compatible=start(name,"?compatible=true")
            assert compatible["mode"]=="video-transcode"
            check_stream(admin,compatible,args.ffmpeg,out,"h264")
        print("PASS direct original, H.264 remux, HEVC stream copy or H.264 encode, decoded MP4/MKV/WebM variants, Range and selected audio frequencies",flush=True)
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as check:
                assert "played" in check(Path(__file__).with_name("video_transcoding_browser.cjs"))
            assert 4400<=start("兼容影片.mkv")["progress"]["positionMs"]<=6400
            print("PASS Edge rendered advancing frames, sought, saved and resumed; direct-player compatibility fallback",flush=True)
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,login,scenario="android_video_transcoding.cjs")
                print("PASS Android WebView opened a converted film, decoded frames and sought",flush=True)
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
        assert originals=={f.name:hashlib.sha256(f.read_bytes()).hexdigest() for f in films.iterdir()}
    previous=base/"rollback"
    rollback(root/"data"/"reader.sqlite3",previous/"data")
    shutil.copytree(films,previous/"videos")
    subprocess.run(["docker","run","--rm","--network","none","--user","0","--entrypoint","chown","--mount",
        f"type=bind,source={(previous/'data').resolve()},target=/db",args.image,"-R","10001:10001","/db"],check=True)
    with instance(previous,args.old_image,videos=True) as (guest,_):
        admin.base=guest.base
        assert next(v for v in admin.call("/videos") if v["id"]==originals["兼容影片.mkv"])["progress"]["positionMs"]>0
        try:
            HTTP.open(guest.base+chosen["src"])
            raise AssertionError("Old server accepted a converted ticket")
        except HTTPError as e: assert e.code==401
    with instance(previous,args.image,videos=True) as (guest,_):
        admin.base=guest.base
        again=admin.call(movie+"/play","POST")
        assert again["audio"]["selected"]==tracks[1]["index"] and again["mode"]=="video-transcode"
    with closing(sqlite3.connect(previous/"data"/"reader.sqlite3")) as db:
        assert db.execute("PRAGMA integrity_check").fetchall()==[("ok",)] and not db.execute("PRAGMA foreign_key_check").fetchone()
    print("PASS rollback and re-upgrade with original bytes, selected audio and progress retained",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-transcode-") as tmp:
        run(parser.parse_args(),Path(tmp))
