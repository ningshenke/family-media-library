"""Read and render the selected embedded track from an authorized OpenList file."""
import argparse
import hashlib
from pathlib import Path
import secrets
import subprocess
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from nas_styled_downloads import media
from notebook import Client, instance
from openlist import FOLDER, docker, storage, wav
from picture_subtitles import generate, check_video
from styled_subtitles import SCRIPT


def frame(ffmpeg, path, sec):
    return subprocess.check_output([ffmpeg, "-v", "error", "-ss", str(sec), "-i", str(path),
                                    "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])


def additional_formats(root, ffmpeg, original):
    for codec in ("dvdsub","dvbsub"):
        output=root/(codec+".mkv")
        subprocess.run([ffmpeg,"-v","error","-fix_sub_duration","-i",str(original),
                        "-map","0:v","-map","0:s:1","-c:v","copy","-c:s",codec,str(output)],check=True)
        yield output, codec[:3].upper()
    output=root/"words.webm"
    subprocess.run([ffmpeg,"-v","error","-i",str(original),"-map","0:v","-map","0:s:0",
                    "-c:v","libvpx-vp9","-threads","1","-c:s","webvtt",str(output)],check=True)
    yield output, "WebVTT"


def exercise(root, args):
    original = generate(args.ffmpeg, root)
    script = root / "caption.ass"
    script.write_text(SCRIPT, encoding="utf8")
    movie = root / "内嵌短片.mkv"
    subprocess.run([args.ffmpeg, "-v", "error", "-i", str(original), "-i", str(script),
                    "-map", "0", "-map", "1:s", "-c", "copy", "-metadata:s:s:2", "language=zho",
                    str(movie)], check=True)
    film = movie.read_bytes()
    owner = {"name":"馆员", "password":secrets.token_urlsafe(20)}
    family = {"name":"家人", "password":secrets.token_urlsafe(20)}
    with storage(None, wav(), b"fixture") as (base, token, nas):
        remote = "/tmp/media/" + movie.name
        docker("exec", "-i", nas, "tee", remote, data=film)
        variants=list(additional_formats(root,args.ffmpeg,original))
        for file,_ in variants:
            docker("exec","-i",nas,"tee","/tmp/media/"+file.name,data=file.read_bytes())
        with instance(root / "room", args.old_image) as (guest, container):
            setup = docker("exec", container, "reader-rs-server", "setup-code").decode().strip()
            admin_key = guest.call("/auth/setup", "POST", dict(owner,code=setup))["token"]
            admin = Client(guest.base, admin_key)
            admin.call("/users", "POST", family)
            key = guest.call("/auth/login", "POST", family)["token"]
            config = dict(name="家庭存储",base=base,root=FOLDER,members=[family["name"]],enabled=True)
            catalog = "/nas/" + admin.call("/nas","POST",dict(config,token=token))["id"]
            admin.call(catalog + "/scan","POST")
            item, = admin.call(catalog + "/files?" + urlencode({"query":movie.name}))["items"]
            endpoint = catalog + "/files/" + item["id"]
            Client(guest.base,key).call(endpoint + "/progress","PUT",dict(positionMs=900,revision=0))
        with instance(root / "room", args.image) as (guest, _):
            admin, member = Client(guest.base, admin_key), Client(guest.base, key)
            pick = endpoint + "/embedded-subtitles"
            guest.call(pick,"POST",status=401)
            grant = member.call(endpoint + "/play","POST")
            assert grant["canReadEmbedded"] and grant["positionMs"] == 900
            tracks = member.call(pick,"POST")["tracks"]
            assert len(tracks) == 3 and len({t["id"] for t in tracks}) == 3
            assert member.call(pick,"POST")["tracks"] == tracks
            assert any("中文" in t["name"] and "ASS" in t["name"] for t in tracks)
            for track in tracks:
                sid = track["id"]
                variant = endpoint + "/sidecars/" + sid
                member.call(variant + "/prepare","POST",timeout=90)
                stream = guest.base + grant["url"] + "/styled/" + sid
                _, copy = media(stream,None)
                rendered = root / "decoded.mp4"
                rendered.write_bytes(copy)
                if "PGS" in track["name"]:
                    check_video(args.ffmpeg,rendered,True)
                else:
                    assert max(frame(args.ffmpeg,rendered,0.1)) < 45
                    active = frame(args.ffmpeg,rendered,1.0)
                    if "ASS" in track["name"]:
                        assert any(b>150 and r<65 for r,b in zip(active[::3],active[2::3]))
                    else:
                        # At 128 × 72 the antialiased test word spans just a few rows.
                        bright = [i for i,r in enumerate(active[::3]) if r>60]
                        assert "SRT" in track["name"] and len(bright)>8
                        assert min(i//128 for i in bright)>40
                    assert max(frame(args.ffmpeg,rendered,2.4)) < 45
                url = guest.base + "/api/v1" + variant + "/download"
                headers, blob = media(url,key)
                digest = hashlib.sha256(copy).hexdigest()
                assert blob == copy and headers["ETag"] == '"sha256-' + digest + '"'
                assert media(url,key,status=206,Range="bytes=13-54",**{"If-Match":headers["ETag"]})[1] == blob[13:55]
            assert media(guest.base + grant["url"],None)[1] == film
            print("PASS rendered MKV SRT, ASS and PGS separately, checked decoded frames, downloads and original bytes",flush=True)
            for file,kind in variants:
                row,=member.call(catalog+"/files?"+urlencode({"query":file.name}))["items"]
                route=catalog+"/files/"+row["id"]
                embedded,=member.call(route+"/embedded-subtitles","POST")["tracks"]
                assert kind in embedded["name"]
                # An identifier from another file must never open a cached rendition.
                member.call(route+"/sidecars/"+sid+"/prepare","POST",status=404)
                variant=route+"/sidecars/"+embedded["id"]
                assert kind in member.call(variant+"/prepare","POST",timeout=60)["name"]
                _, blob=media(guest.base+"/api/v1"+variant+"/download",key)
                rendered.write_bytes(blob)
                if kind=="WebVTT":
                    assert max(frame(args.ffmpeg,rendered,1))>60 and max(frame(args.ffmpeg,rendered,2.4))<45
                else:
                    check_video(args.ffmpeg,rendered,True)
            print("PASS WebM WebVTT, DVD and DVB renditions and cross-file track isolation",flush=True)
            if args.browser:
                with browser_session(guest.base, root, family["password"]) as run:
                    run(Path(__file__).with_name("nas_embedded_subtitles_browser.cjs"))
                print("PASS browser discovered tracks, selected PGS, downloaded that rendition and decoded it offline",flush=True)
            if args.apk:
                adb = install_emulator_apk(args)
                run_webview(args,adb,guest.base,family,"android_nas_embedded_subtitles.cjs")
            admin.call("/settings/media","PUT",{"readEmbeddedSubtitles":False},204)
            assert not member.call(endpoint + "/play","POST")["canReadEmbedded"]
            member.call(pick,"POST",status=403)
            media(stream,None,status=403)
            media(url,key,status=403)
            admin.call("/settings/media","PUT",{"readEmbeddedSubtitles":True},204)
            admin.call(catalog,"PUT",dict(config,revision=1,members=[]))
            member.call(pick,"POST",status=404)
            media(url,key,status=404)
            admin.call(catalog,"PUT",dict(config,revision=2))
            prior_position=member.call(endpoint+"/play","POST")["positionMs"]
            docker("exec","-i",nas,"tee",remote,data=film+b"changed")
            member.call(pick,"POST",status=409)
            media(url,key,status=409)
            print("PASS warm catalog and rendition enforce administrator setting, directory grants and changed remote original",flush=True)
        with instance(root / "room",args.old_image) as (guest,_):
            assert Client(guest.base,key).call(endpoint + "/play","POST")["positionMs"] == prior_position
            print("PASS previous service reads existing playback record",flush=True)


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for k in ("image","old-image","ffmpeg"):
        parser.add_argument("--"+k,required=True)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--adb")
    parser.add_argument("--serial")
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="family-nas-embedded-") as tmp:
        root=Path(tmp)
        (root/"room").mkdir()
        exercise(root,args)
