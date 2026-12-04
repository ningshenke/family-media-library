"""Exercise a 0.89 household upgrade and real OpenList subtitle, metadata and lyric reads."""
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
from openlist import FOLDER, NAME, docker, get_slice, storage, wav

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_89 import rollback


def exercise(root, args):
    video = root / "sample.mp4"
    subprocess.run([args.ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                    "color=c=blue:s=160x96:r=12", "-t", "12", "-c:v", "libx264", "-pix_fmt",
                    "yuv420p", "-movflags", "+faststart", str(video)], check=True)
    movie = "家庭短片"
    cue = "1\r\n00:00:01,000 --> 00:00:09,000\r\n江上字幕\r\n"
    lrc = "[offset:100]\n[00:00.20]清晨\n[00:04.10]荷叶"
    xml = "<movie><title>江上的船</title><year>2025</year><genre>家庭</genre><plot>测试简介</plot></movie>"
    admin_auth = {"name":"馆员","password":secrets.token_urlsafe(20)}
    member_auth = {"name":"成员","password":secrets.token_urlsafe(20)}
    with storage(None, wav(), video.read_bytes()) as (base, token, nas):
        def write(name, data):
            docker("exec", "-i", nas, "tee", "/tmp/media/"+name, data=data)
        write(movie+".zh.srt", cue.encode("gb18030"))
        write(movie+".en.VTT", b"WEBVTT\n\n00:01.000 --> 00:08.000\nOn the river\n")
        write(movie+".invalid.vtt", b"bad")
        write(movie+".nfo", xml.encode())
        write("专辑/"+movie+".en.srt", cue.encode())
        write(movie+".长版.mp4", video.read_bytes())
        write(movie+".长版.srt", cue.replace("江上字幕","另一版").encode())
        audio_stem = NAME.rsplit(".",1)[0]
        lyric = "专辑/"+audio_stem+".lrc"
        write(lyric, lrc.encode("gb18030"))
        with instance(root,args.old_image) as (guest, old):
            code = docker("exec", old, "reader-rs-server", "setup-code").decode().strip()
            key = guest.call("/auth/setup","POST",dict(admin_auth,code=code))["token"]
            admin = Client(guest.base,key)
            admin.call("/users","POST",member_auth)
            other_key = guest.call("/auth/login","POST",member_auth)["token"]
            config = {"name":"家庭测试库","base":base,"root":FOLDER,"enabled":True,"members":["成员"]}
            lib = admin.call("/nas","POST",dict(config,token=token))["id"]
            catalog = "/nas/"+lib
            assert admin.call(catalog+"/scan","POST")["count"] == 204
        with instance(root,args.image) as (guest,_):
            with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db:
                assert db.execute("pragma user_version").fetchone()==(55,)
            admin, member = Client(guest.base,key), Client(guest.base,other_key)
            def endpoint(query):
                hits = admin.call(catalog+"/files?"+urlencode({"query":query}))["items"]
                return catalog+"/files/"+next(f["id"] for f in hits if f["name"]==query)
            film, sound, edition = endpoint(movie+".mp4"), endpoint(NAME), endpoint(movie+".长版.mp4")
            def tracks(path):
                return {a["name"]:path+"/sidecars/"+a["id"] for a in admin.call(path+"/play","POST")["sidecars"]}
            assert not tracks(film)
            assert admin.call(catalog+"/scan","POST")["count"] == 204
            captions = tracks(film)
            assert set(captions)=={movie+t for t in [".en.VTT",".zh.srt",".nfo",".invalid.vtt"]}
            srt = captions[movie+".zh.srt"]
            nfo = captions[movie+".nfo"]
            assert "00:00:01.000 --> 00:00:09.000\n江上字幕" in member.call(srt)["vtt"]
            assert member.call(nfo)["info"]["title"]=="江上的船"
            member.call(captions[movie+".invalid.vtt"],status=400)
            assert set(tracks(edition))=={movie+".长版.srt"}
            guest.call(srt,status=401)
            member.call(srt.replace(film,edition),status=404)
            lyric_url = tracks(sound)[audio_stem+".lrc"]
            lines = member.call(lyric_url)["lines"]
            assert [(c["ms"],c["text"]) for c in lines]==[(100,"清晨"),(4000,"荷叶")]
            grant = admin.call(film+"/play","POST")
            get_slice(guest.base+grant["url"],206,video.read_bytes())
            admin.call(film+"/progress","PUT",{"positionMs":2750,"revision":0})

            if args.browser:
                with browser_session(guest.base,root,admin_auth["password"]) as run:
                    run(Path(__file__).with_name("nas_sidecars_browser.cjs"))
                print("PASS browser showed an active Chinese subtitle, changed track, recovered from malformed subtitles, displayed NFO and followed a lyric seek",flush=True)
            if args.apk:
                adb = install_emulator_apk(args)
                run_webview(args,adb,guest.base,admin_auth,"android_nas_sidecars.cjs")

            admin.call(catalog,"PUT",dict(config,members=[],revision=1))
            member.call(srt,status=404)
            member.call(lyric_url,status=404)
            member.call(nfo,status=404)
            # A failed upstream scan keeps the entire previous catalog committed.
            admin.call(catalog+"/scan","POST")
            docker("exec",nas,"mv","/tmp/media","/tmp/media-away")
            try:
                admin.call(catalog+"/scan","POST",status=502)
                assert tracks(film)==captions
                assert admin.call(nfo)["info"]["title"]=="江上的船"
            finally:
                docker("exec",nas,"mv","/tmp/media-away","/tmp/media")
            write(movie+".nfo",xml.replace("江上的船","家庭新的片名").encode())
            write(lyric, "[00:01.00]改过的歌词".encode())
            admin.call(lyric_url,status=409)
            docker("exec",nas,"rm","/tmp/media/"+movie+".en.VTT")
            admin.call(catalog+"/scan","POST")
            admin.call(lyric_url,status=404)
            admin.call(nfo,status=404)
            assert admin.call(tracks(film)[movie+".nfo"])["info"]["title"]=="家庭新的片名"
            assert admin.call(tracks(sound)[audio_stem+".lrc"])["lines"][0]["text"]=="改过的歌词"
            assert movie+".en.VTT" not in tracks(film)
            admin.call(captions[movie+".en.VTT"],status=404)
            saved=admin.call(film+"/play","POST")["positionMs"]
        recovery=root/"recovery"
        rollback(root/"data"/"reader.sqlite3",recovery/"data")
        with closing(sqlite3.connect(recovery/"data"/"reader.sqlite3")) as db:
            assert db.execute("pragma user_version").fetchone()==(54,)
            assert not db.execute("select 1 from sqlite_master where name like 'nas_sidecar_%'").fetchone()
        with instance(recovery,args.old_image) as (guest,_):
            assert Client(guest.base,key).call(film+"/play","POST")["positionMs"]==saved
        with instance(recovery,args.image) as (guest,_):
            client=Client(guest.base,key)
            client.call(catalog+"/scan","POST")
            assert len(client.call(film+"/play","POST")["sidecars"])==3
            with closing(sqlite3.connect(recovery/"data"/"reader.sqlite3")) as db:
                assert db.execute("pragma user_version").fetchone()==(55,)
                assert db.execute("pragma integrity_check").fetchone()==("ok",)
                assert not db.execute("pragma foreign_key_check").fetchone()
    print("PASS directory matching, alternate edition, parse errors, Range playback, member revocation, scan failure, changed/deleted sidecars and downgrade/re-upgrade")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for arg in ("image","old-image"): parser.add_argument("--"+arg,required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--serial")
    with tempfile.TemporaryDirectory(prefix="family-sidecars-") as directory:
        exercise(Path(directory),parser.parse_args())
