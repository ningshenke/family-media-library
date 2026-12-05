"""Move a household library with offline Android playback edits to a new address."""
import argparse
from copy import copy
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import time

from address_recovery import launcher, origin, screen
from android_session import enter_room, install_emulator_apk, run_webview, tap_control
from audio_uploads import sample
from music_lists import until
from notebook import Client, instance
from offline_media import catalog
from openlist import docker, FOLDER, NAME, storage
from originals import scan_video
from video_versions import video


def exercise(args, root):
    old_app = copy(args)
    old_app.apk = args.old_apk
    adb = install_emulator_apk(old_app)
    source = root / "original"
    for kind, folder in [("music","原声"),("audiobooks","旅途"),("videos","影片")]:
        (source/kind/folder).mkdir(parents=True)
    (source/"music"/"原声"/"海风.wav").write_bytes(sample(60))
    (source/"audiobooks"/"旅途"/"渡口.wav").write_bytes(sample(61))
    (source/"audiobooks"/"旅途"/"渡口续章.wav").write_bytes(sample(62))
    movie = source/"videos"/"影片"/"星港.mp4"
    video(args.ffmpeg, movie, 18)
    member = dict(name="家人", password=secrets.token_urlsafe(20))
    admin = dict(name="馆员", password=secrets.token_urlsafe(20))

    def view(base, auth, mode, enter=False, extra=(), script="android_moved_media.cjs"):
        return run_webview(args, adb, base, auth, script, enter, (mode, *extra))

    def signed(guest, credentials):
        return Client(guest.base, guest.call("/auth/login","POST",credentials)["token"])

    with storage(None,sample(64),movie.read_bytes()) as (base,token,nas):
        docker("exec","-i",nas,"tee","/tmp/media/专辑/江畔续章.wav",data=sample(63))
        with instance(source,args.image,audio=True,videos=True) as (guest,box):
            code = docker("exec",box,"reader-rs-server","setup-code").decode().strip()
            manager = Client(guest.base,guest.call("/auth/setup","POST",dict(admin,code=code))["token"])
            manager.call("/users","POST",member)
            scan_video(manager)
            for kind in ["music","audiobooks"]:
                manager.call("/"+kind+"/scan","POST")
            config = dict(name="家庭目录",base=base,root=FOLDER,enabled=True,direct=True)
            lib = "/nas/"+manager.call("/nas","POST",dict(config,token=token))["id"]
            manager.call(lib+"/scan","POST")
            manager.call(lib,"PUT",dict(config,revision=1,members=[member["name"]]))
            old = guest.base
            view(old,member,"download",True)
        enter_room(adb,origin(old),offline=True)
        view(old,member,"offline",script="android_offline_media.cjs")
        for title in ["海风", "渡口续章", NAME]:
            enter_room(adb,origin(old),offline=True)
            view(old,member,"play",extra=(title,))
            def playing():
                return any("package=dev.readerrs.app" in entry and "PLAYING(3)" in entry and
                           any(title in line and "description=" in line for line in entry.splitlines())
                           for entry in adb("shell","dumpsys","media_session").split("ownerPid="))
            until(playing,"native offline playback: "+title,25)
            time.sleep(3)
            adb("shell","cmd","media_session","dispatch","pause")
            time.sleep(1)
        print("PASS old APK downloaded film, music, audiobook and NAS; old server stopped; video sought and all three audio files played offline",flush=True)
        adb = install_emulator_apk(args)
        moved = root/"new"
        shutil.copytree(source,moved)
        with instance(moved,args.image,audio=True,videos=True) as (guest,_):
            assert guest.base != old
            manager = signed(guest,admin)
            observer = signed(guest,member)

            def open_list():
                launcher(adb)
                tap_control(adb,"text","换址后找回旧下载")
                tap_control(adb,"text","选择旧地址")
                tap_control(adb,"text",origin(old))
                tap_control(adb,"text","核对待同步的影音进度")

            def tap(label):
                tap_control(adb,"text",label)

            view(guest.base,admin,"login",True)
            open_list()
            screen(adb,"书房或账号与旧下载不一致")
            enter_room(adb,origin(guest.base))
            view(guest.base,admin,"logout",script="android_address_recovery.cjs")
            view(guest.base,member,"login")
            film, = catalog(observer,"video")
            song, = catalog(observer,"music")
            first = next(item for item in catalog(observer,"audiobook") if item["title"]=="渡口")
            second, = catalog(observer,"audiobook",q="续章")
            def media_position(item):
                return catalog(observer,"nas" if "library" in item else item["kind"],id=item["id"])[0]["progress"]
            def save_audio(item, ms):
                return observer.call("/offline/media/audio-progress","PUT",dict(chapter=item["id"],revision=0,positionMs=ms,durationMs=60000))
            def save_film(ms, rev):
                return observer.call("/videos/"+film["id"]+"/progress","PUT",dict(revision=rev,positionMs=ms,durationMs=18000))["revision"]
            rev = save_film(8500,0)
            save_audio(song,9000)
            save_audio(first,10000)
            nas_track, = catalog(observer,"nas",q=NAME)
            sibling, = catalog(observer,"nas",q="江畔续章.wav")
            def mark_nas(item,ms):
                return observer.call(lib+"/files/"+item["id"]+"/download-progress","PUT",dict(media_position(item),positionMs=ms))
            mark_nas(sibling,15000)
            open_list()
            screen(adb,"待同步影音")
            tap("影片 · 星港")
            screen(adb,"0:00:04")
            rev = save_film(11000,rev)
            tap("采用手机位置")
            screen(adb,"影音进度已变化")
            assert media_position(film)["positionMs"]==11000
            tap("影片 · 星港")
            tap("采用手机位置")
            screen(adb,"已确认。")
            saved = media_position(film)
            assert saved["positionMs"]==4000 and saved["revision"]==rev+1, saved
            tap("音乐 · 海风")
            tap("保留新书房位置")
            screen(adb,"已确认。")
            assert media_position(song)["positionMs"]==9000 and media_position(song)["revision"]==1
            tap("有声书 · 渡口续章")
            screen(adb,"新书房：渡口")
            tap("采用手机位置")
            screen(adb,"已确认。")
            saved = media_position(second)
            assert saved["chapter"]==second["id"] and saved["positionMs"]>=2000 and saved["revision"]==2, saved
            assert catalog(manager,"video")[0]["progress"]["revision"]==0
            print("PASS separate account refused, film conflict retried, music retained and audiobook chapter restored",flush=True)
            label = ("音乐" if nas_track["kind"]=="music" else "有声书")+" · "+NAME
            manager.call(lib,"PUT",dict(config,revision=2,members=[]))
            tap(label)
            screen(adb,"当前账号找不到原来的文件")
            assert catalog(observer,"nas",id=nas_track["id"])==[]
            manager.call(lib,"PUT",dict(config,revision=3,members=[member["name"]]))
            tap(label)
            screen(adb,"作品续播：江畔续章.wav")
            mark_nas(sibling,17000)
            tap("采用手机位置")
            screen(adb,"影音进度已变化")
            assert media_position(nas_track)["revision"]==0
            tap(label)
            tap("采用手机位置")
            screen(adb,"没有待同步的影音进度")
            saved = media_position(nas_track)
            assert saved["positionMs"]>=2000 and saved["revision"]==1
            assert observer.call(lib+"/works/"+nas_track["collectionId"])["resume"]["id"]==nas_track["id"]
            open_list()
            screen(adb,"没有待同步的影音进度")
            view(old,member,"storage",script="android_moved_media_storage.cjs")
            print("PASS different account refused, concurrent film and cross-track NAS changes preserved, NAS grant rechecked; other session resumed selected time and chapter, music retained and fresh recovery list empty",flush=True)
        with instance(moved,args.image,audio=True,videos=True) as (guest,_):
            observer = signed(guest,member)
            assert media_position(film)["positionMs"]==4000
            assert media_position(second)["chapter"]==second["id"]
            assert media_position(song)["positionMs"]==9000
            assert media_position(nas_track)["positionMs"]==saved["positionMs"]
            video_play = observer.call("/videos/"+film["id"]+"/play","POST")
            assert video_play["progress"]["positionMs"]==4000
            for item, path in [(song,"music/albums"),(second,"audiobooks")]:
                grant = observer.call("/"+path+"/"+item["work"]+"/play","POST")
                plan = Client(guest.base,grant["control"]).call("/listen")["playFrom"]
                assert plan["chapter"]==item["id"] and plan["positionMs"]==media_position(item)["positionMs"], plan
            print("PASS all four choices persisted across a destination restart",flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--apk", type=Path, required=True)
    parser.add_argument("--old-apk", type=Path, required=True)
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--serial", required=True)
    with tempfile.TemporaryDirectory(prefix="family-moved-media-") as tmp:
        exercise(parser.parse_args(), Path(tmp))
