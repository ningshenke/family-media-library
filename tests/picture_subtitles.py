"""Verify the actual decoded bitmap in a synthetic movie before, during and after a caption."""
import argparse
import hashlib
from pathlib import Path
import secrets
import shutil
import struct
import subprocess
import sys
import tempfile
from urllib.error import HTTPError
from urllib.request import Request

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, HTTP, instance
from originals import scan_video

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_85 import rollback


def generate(ffmpeg, root):
    def segment(ms, kind, data):
        return b"PG"+struct.pack(">IIBH",ms*90,ms*90,kind,len(data))+data
    def composition(serial, objects):
        return struct.pack(">HHBHBBBB",128,72,0x10,serial,0x80,0,0,len(objects))+b"".join(objects)
    obj=struct.pack(">HBBHH",0,0,0,50,20)
    raster=struct.pack(">HH",16,8)+(bytes([1])*16+b"\0\0")*8
    display=[(0x16,composition(0,[obj])),(0x17,struct.pack(">BBHHHH",1,0,50,20,16,8)),
             (0x14,bytes([0,0,0,16,128,128,0,1,235,128,128,255])),
             (0x15,struct.pack(">HBB",0,0,0xc0)+len(raster).to_bytes(3,"big")+raster),(0x80,b"")]
    (root/"picture.sup").write_bytes(b"".join(segment(0,k,data) for k,data in display)+
                                     segment(1000,0x16,composition(1,[]))+segment(1000,0x80,b""))
    (root/"words.srt").write_text("1\n00:00:00,500 --> 00:00:01,500\nExample\n",encoding="utf8")
    (root/"videos").mkdir()
    film=root/"videos"/"图形字幕.mkv"
    subprocess.run([ffmpeg,"-v","error","-nostdin","-f","lavfi","-i","color=black:s=128x72:r=20:d=3",
        "-f","lavfi","-i","sine=frequency=330:duration=3","-i","words.srt","-itsoffset","0.5","-f","sup","-i","picture.sup",
        "-map","0:v","-map","1:a","-map","2:s","-map","3:s","-c:v","libx264","-threads","1","-c:a","aac",
        "-c:s","copy",str(film)],cwd=root,check=True)
    return film


def check_video(ffmpeg,file,captioned):
    data=subprocess.check_output([ffmpeg,"-v","error","-i",str(file),"-map","0:v","-vf","fps=20",
                                  "-pix_fmt","gray","-f","rawvideo","pipe:1"])
    size=128*72
    assert len(data)>=55*size
    for frame in (2,14,24,43):
        pixels=data[size*frame:size*(frame+1)]
        bright={(n%128,n//128) for n,c in enumerate(pixels) if c>160}
        expected={(x,y) for y in range(20,28) for x in range(50,66)} if captioned and frame in (14,24) else set()
        assert bright==expected,(frame,len(bright),len(expected))


def exercise(args,root):
    film=generate(args.ffmpeg,root)
    variants={}
    for codec in ("dvdsub","dvbsub"):
        output=film.parent/(codec+".mkv")
        subprocess.run([args.ffmpeg,"-v","error","-nostdin","-fix_sub_duration","-i",str(film),
                        "-map","0:v","-map","0:s:1","-c:v","copy","-c:s",codec,str(output)],check=True)
        variants[codec]=hashlib.sha256(output.read_bytes()).hexdigest()
    movie=hashlib.sha256(film.read_bytes()).hexdigest()
    base="/videos/"+movie
    login=dict(name="馆员",password=secrets.token_urlsafe(24))
    other=dict(name="家人",password=secrets.token_urlsafe(24))
    with instance(root,args.old_image,videos=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",other);family=Client(guest.base,guest.call("/auth/login","POST",other)["token"])
        scan_video(admin)
        admin.call("/settings/media","PUT",{"readEmbeddedSubtitles":True},204)
    with instance(root,args.image,videos=True) as (guest,_):
        family.base=admin.base=guest.base
        catalog=admin.call(base+"/subtitles?picture=true")
        pgs,= [t for t in catalog["tracks"] if t["picture"]]
        track=pgs["id"]
        assert "PGS" in pgs["label"] and all(not t.get("picture") for t in admin.call(base+"/subtitles")["tracks"])
        def acquire(user,choice):
            return user.call(base+"/play?picture="+choice,"POST")
        def download(grant,name,captioned):
            with HTTP.open(guest.base+grant["src"],timeout=40) as res:
                file=root/name;file.write_bytes(res.read());tag=res.headers["ETag"]
            with HTTP.open(Request(guest.base+grant["src"],headers={"Range":"bytes=16-51","If-Range":tag})) as res:
                assert res.status==206 and res.read()==file.read_bytes()[16:52]
            check_video(args.ffmpeg,file,captioned)
            return tag
        plain=download(acquire(admin,"off"),"plain.mp4",False)
        painted=acquire(admin,track)
        assert painted["picture"]==track and download(painted,"painted.mp4",True)!=plain
        for codec,video_id in variants.items():
            route="/videos/"+video_id
            subtitle,=admin.call(route+"/subtitles?picture=true")["tracks"]
            assert subtitle["picture"] and codec[:3].upper() in subtitle["label"]
            grant=admin.call(route+"/play?picture="+subtitle["id"],"POST")
            download(grant,codec+".mp4",True)
        assert acquire(family,"selected")["picture"] is None
        admin.call(base+"/subtitle-choice","PUT",dict(track=track,revision=catalog["revision"]))
        assert acquire(admin,"selected")["picture"]==track and acquire(family,"selected")["picture"] is None
        text,=[t for t in catalog["tracks"] if not t["picture"]]
        admin.call(base+"/play?picture="+text["id"],"POST",status=400)
        admin.call("/settings/media","PUT",{"readEmbeddedSubtitles":False},204)
        try:
            HTTP.open(guest.base+painted["src"])
        except HTTPError as e:
            assert e.code==403
        else:
            raise AssertionError("Disabled caption ticket returned media")
        assert acquire(admin,"selected")["picture"] is None
        admin.call("/settings/media","PUT",{"readEmbeddedSubtitles":True},204)
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as run:
                run(Path(__file__).with_name("picture_subtitles_browser.cjs"))
            print("PASS Edge switched subtitles at the same position, sought both ways and decoded the downloaded graphic offline",flush=True)
        if args.apk:
            adb=install_emulator_apk(args)
            try:run_webview(args,adb,guest.base,login,scenario="android_picture_subtitles.cjs")
            finally:adb("shell","am","force-stop","dev.readerrs.app")
            print("PASS installed Android WebView rendered the picture, cleared it and switched tracks in place",flush=True)
        assert film.is_file() and hashlib.sha256(film.read_bytes()).hexdigest()==movie
    previous=root/"previous";previous.mkdir();rollback(root/"data"/"reader.sqlite3",previous/"data")
    shutil.copytree(root/"videos",previous/"videos")
    with instance(previous,args.old_image,videos=True) as (guest,_):
        admin.base=guest.base
        try:HTTP.open(guest.base+painted["src"])
        except HTTPError as e:assert e.code==401
        else:raise AssertionError("Previous image accepted a ticket for a different rendition")
        assert admin.call(base+"/play","POST")["src"]
    with instance(previous,args.image,videos=True) as (guest,_):
        admin.base=guest.base
        assert any(t["id"]==track for t in admin.call(base+"/subtitles?picture=true")["tracks"])
    print("PASS bitmap position, presentation and clear times, range playback, personal selection, administrator switch, still-readable original, rollback and re-upgrade",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ffmpeg",required=True);parser.add_argument("--old-image",required=True);parser.add_argument("--image",required=True)
    parser.add_argument("--browser",action="store_true");parser.add_argument("--adb",default="adb");parser.add_argument("--serial");parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-subtitles-") as tmp:
        exercise(parser.parse_args(),Path(tmp))
