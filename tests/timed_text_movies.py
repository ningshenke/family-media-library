"""Exercise local and OpenList MP4/MOV subtitles, including an older MOV without ftyp."""
import argparse
import hashlib
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from nas_styled_downloads import media
from notebook import Client, instance
from openlist import FOLDER, docker, storage, wav
from originals import scan_video
from upload_directories import append, spec


def movies(root, ffmpeg):
    for name,start,end,words in [("zh","00:00:00,350","00:00:01,150","第一行中文"),("en","00:00:01,650","00:00:02,450","Second language")]:
        (root/(name+".srt")).write_text(f"1\n{start} --> {end}\n{words}\n",encoding="utf8")
    for ext in ("mp4","mov"):
        out=root/("本地双语."+ext if ext=="mp4" else "上传双语.mov")
        subprocess.run([ffmpeg,"-v","error","-f","lavfi","-i","color=black:s=384x216:r=20:d=3.2",
                        "-i",str(root/"zh.srt"),"-i",str(root/"en.srt"),"-map","0:v","-map","1:s","-map","2:s",
                        "-c:v","libx264","-threads","1","-c:s","mov_text","-metadata:s:s:0","language=zho",
                        "-metadata:s:s:1","language=eng","-metadata:s:s:0","handler_name=Chinese captions",
                        "-metadata:s:s:1","handler_name=English captions",str(out)],check=True)
        if ext=="mov":
            data=out.read_bytes()
            assert data[4:8]==b"ftyp"
            # Preserve chunk offsets but exercise QuickTime's optional file-type atom.
            out.write_bytes(data[:4]+b"free"+data[8:])
        yield out


def painted(ffmpeg, path, english):
    frames=subprocess.check_output([ffmpeg,"-v","error","-i",str(path),"-map","0:v",
                                    "-vf","fps=10","-f","rawvideo","-pix_fmt","gray","pipe:1"])
    pixels=384*216
    for n in [1,7,14,20,28]:
        frame=frames[n*pixels:(n+1)*pixels]
        assert len(frame)==pixels
        bright=sum(v>110 for v in frame)
        assert (bright>16 if n==(20 if english else 7) else bright==0), (path.name,n,bright)


def exercise(root,args):
    mp4,mov=movies(root,args.ffmpeg)
    room=root/"room"; room.mkdir()
    originals=room/"videos"; originals.mkdir()
    shutil.copy2(mp4,originals/mp4.name)
    admin_form=dict(name="馆员",password=secrets.token_urlsafe(22))
    member_form=dict(name="家人",password=secrets.token_urlsafe(22))
    with storage(None,wav(),mp4.read_bytes()) as (base,token,nas):
        docker("exec","-i",nas,"tee","/tmp/media/"+mov.name,data=mov.read_bytes())
        with instance(room,args.old_image,videos=True) as (guest,container):
            code=docker("exec",container,"reader-rs-server","setup-code").decode().strip()
            admin_key=guest.call("/auth/setup","POST",dict(admin_form,code=code))["token"]
            admin=Client(guest.base,admin_key)
            admin.call("/users","POST",member_form)
            key=guest.call("/auth/login","POST",member_form)["token"]
            scan_video(admin)
            config=dict(name="试映室",base=base,root=FOLDER,members=["家人"],enabled=True)
            catalog="/nas/"+admin.call("/nas","POST",dict(config,token=token))["id"]
            admin.call(catalog+"/scan","POST")
        with instance(room,args.image,videos=True) as (guest,_):
            admin,member=Client(guest.base,admin_key),Client(guest.base,key)
            data=mov.read_bytes()
            task=admin.call("/video-uploads","POST",spec(mov.name,data))
            url="/video-uploads/"+task["id"]
            append(admin,url,0,data[:400])
            assert admin.call("/video-uploads","POST",spec(mov.name,data))["received"]==400
            append(admin,url,400,data[400:]);admin.call(url+"/finish","POST")
            scan_video(admin)
            for movie in [mp4,mov]:
                prefix="/videos/"+hashlib.sha256(movie.read_bytes()).hexdigest()
                tracks=member.call(prefix+"/subtitles?picture=true&styled=true")["tracks"]
                assert len(tracks)==2 and all("Timed Text" in t["label"] for t in tracks),tracks
                grant=member.call(prefix+"/play?picture=selected&styled=true&textTracks=true","POST")
                if movie==mp4:
                    assert grant["mode"]=="direct" and media(guest.base+grant["src"],None)[1]==movie.read_bytes()
                else:
                    assert grant["mode"]=="remux",grant["mode"]
                nas_name="家庭短片.mp4" if movie==mp4 else mov.name
                item,=member.call(catalog+"/files?"+urlencode({"query":nas_name}))["items"]
                endpoint=catalog+"/files/"+item["id"]
                remote=member.call(endpoint+"/embedded-subtitles","POST")["tracks"]
                assert len(remote)==2
                revision=0
                for english in (False,True):
                    language="英语" if english else "中文"
                    # Some QuickTime writers leave the packed language undefined and store only the handler.
                    def matches(label):
                        return language in label or ("English" if english else "Chinese") in label
                    t,=[t for t in tracks if matches(t["label"])]
                    track=t["id"]
                    vtt_url=guest.base+grant["src"]+"/subtitles/"+track
                    headers,vtt=media(vtt_url,None)
                    text=vtt.decode()
                    assert headers["Content-Type"].startswith("text/vtt")
                    assert ("Second language" if english else "第一行中文") in text and ("第一行中文" if english else "Second language") not in text,text
                    revision=member.call(prefix+"/subtitle-choice","PUT",dict(track=track,revision=revision))["revision"]
                    assert admin.call(prefix+"/subtitles")["selected"] is None
                    local=member.call(prefix+"/play?picture=selected&styled=true","POST",timeout=90)
                    assert local["picture"]==track and matches(local["pictureLabel"]),local
                    label=language+movie.suffix
                    target=root/("local-"+label+".mp4")
                    _,rendered=media(guest.base+local["src"],None)
                    target.write_bytes(rendered);painted(args.ffmpeg,target,english)
                    selected,=[t for t in remote if matches(t["name"])]
                    path=endpoint+"/sidecars/"+selected["id"]+"/download"
                    member.call(path,"POST",timeout=90)
                    remote_url=guest.base+"/api/v1"+path
                    headers,copy=media(remote_url,key)
                    assert headers["ETag"]=='"sha256-'+hashlib.sha256(copy).hexdigest()+'"'
                    assert media(remote_url,key,status=206,Range="bytes=23-56")[1]==copy[23:57]
                    target.write_bytes(copy);painted(args.ffmpeg,target,english)
                assert member.call(prefix+"/subtitles")["selected"]==track
                assert member.call(prefix+"/play?picture=selected&styled=true&textTracks=true","POST")["picture"] is None
                print("PASS",movie.suffix,"both language texts, timed frames, local and NAS downloads, account isolation",flush=True)
            if args.browser:
                with browser_session(guest.base,root,member_form["password"]) as run:
                    run(Path(__file__).with_name("timed_text_movies_browser.cjs"))
                print("PASS Edge selected the NAS MOV subtitle, switched text on the local original and cold-played the selected local subtitle from the offline copy",flush=True)
            if args.apk:
                adb=install_emulator_apk(args)
                run_webview(args,adb,guest.base,member_form,"android_timed_text_movies.cjs")
            # Explicitly select the second language for the cross-version readback.
            prior=member.call(prefix+"/subtitles")
            member.call(prefix+"/subtitle-choice","PUT",dict(track=track,revision=prior["revision"]))
            admin.call("/settings/media","PUT",{"readEmbeddedSubtitles":False},204)
            media(vtt_url,None,status=403);media(remote_url,key,status=403)
            media(guest.base+local["src"],None,status=403)
            assert member.call(prefix+"/subtitles")["tracks"]==[]
            admin.call("/settings/media","PUT",{"readEmbeddedSubtitles":True},204)
            admin.call(catalog,"PUT",dict(config,revision=1,members=[]))
            media(remote_url,key,status=404)
            print("PASS disabled tracks and expired NAS authorization deny subsequent reads",flush=True)
        with instance(room,args.old_image,videos=True) as (guest,_):
            member=Client(guest.base,key)
            assert member.call(prefix+"/subtitles")["selected"]==track
            print("PASS previous server reads persisted subtitle choice",flush=True)


if __name__=="__main__":
    ap=argparse.ArgumentParser(description=__doc__)
    for k in ("image","old-image","ffmpeg"):
        ap.add_argument("--"+k,required=True)
    ap.add_argument("--browser",action="store_true")
    ap.add_argument("--apk",type=Path);ap.add_argument("--adb");ap.add_argument("--serial")
    args=ap.parse_args()
    with tempfile.TemporaryDirectory(prefix="family-timed-text-") as tmp:
        exercise(Path(tmp),args)
