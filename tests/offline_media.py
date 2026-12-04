"""Use isolated media, two local accounts, Edge offline mode and a stopped fixture network on Android."""
import argparse
from pathlib import Path
import secrets
import subprocess
import tempfile
from urllib.parse import urlsplit,urlencode

from android_session import enter_room,install_emulator_apk,run_webview
from audio_uploads import sample
from browser_session import browser_session
from notebook import Client,instance
from originals import scan_video,play_bytes
from video_versions import video


def catalog(user,kind,**args):
    return user.call("/offline/media?"+urlencode(dict(kind=kind,**args)))["items"]


def exercise(args,root):
    for kind,folder in [("music","原声"),("audiobooks","旅途"),("videos","影片")]:
        (root/kind/folder).mkdir(parents=True)
    (root/"music"/"原声"/"海风.wav").write_bytes(sample(180))
    (root/"audiobooks"/"旅途"/"渡口.wav").write_bytes(sample(9))
    (root/"audiobooks"/"旅途"/"渡口续章.wav").write_bytes(sample(7))
    film=video(args.ffmpeg,root/"videos"/"影片"/"星港.mp4",9)
    login=dict(name="馆员",password=secrets.token_urlsafe(22))
    second=dict(name="家人",password=secrets.token_urlsafe(22))
    with instance(root,args.old_image,audio=True,videos=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",second)
        user=Client(guest.base,guest.call("/auth/login","POST",second)["token"])
        scan_video(admin)
        for kind in ["music","audiobooks"]:admin.call("/"+kind+"/scan","POST")
    with instance(root,args.image,audio=True,videos=True) as (guest,cid):
        admin.base=user.base=guest.base
        guest.call("/offline/media?kind=music",status=401)
        song=catalog(admin,"music",q="原声")[0]
        chapter=catalog(user,"audiobook",q="旅途")[0]
        guest.call("/offline/media/audio/"+song["id"],status=401)
        assert catalog(user,"video")[0]["id"]==film and chapter["title"]=="渡口"
        online=user.call("/audiobooks/"+chapter["work"]+"/play","POST")
        scoped=Client(guest.base,online["control"])
        assert scoped.call("/listen")["id"]==chapter["work"]
        scoped.call("/offline/media?kind=music",status=401)
        play_bytes(user,"/api/v1/play/audio/"+online["stream"]+"/"+chapter["id"],sample(9))
        scoped.call("/listen","PUT",dict(chapter=chapter["id"],positionMs=600,durationMs=9000,revision=0))
        assert catalog(user,"audiobook")[0]["progress"]["positionMs"]==600
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as check:
                assert "offline" in check(Path(__file__).with_name("offline_media_browser.cjs"))
                assert catalog(admin,"audiobook")[0]["progress"]["revision"]==0
                admin.call("/videos/"+film+"/progress","PUT",dict(revision=0,positionMs=5500,durationMs=9000))
                assert "synced" in check(Path(__file__).with_name("offline_media_reconnect.cjs"))
            for kind,item,pos in [("video",film,4500),("music",song["id"],4000),("audiobook",chapter["id"],3400)]:
                saved=catalog(admin,kind,id=item)[0]["progress"]
                assert abs(saved["positionMs"]-pos)<250,saved
                assert catalog(user,kind,id=item)[0]["progress"]["revision"]==(1 if kind=="audiobook" else 0)
            assert catalog(admin,"audiobook")[0]["progress"]["chapter"]==catalog(admin,"audiobook",q="续章")[0]["id"]
            print("PASS Edge interrupted second chunk, resumed three downloads, reloaded with network disabled, played and sought all three, resolved cross-device conflict and removed local media",flush=True)
        if args.serial:
            adb=install_emulator_apk(args)
            def web(mode,enter=False):
                return run_webview(args,adb,guest.base,second,scenario="android_offline_media.cjs",enter=enter,extra_args=(mode,))
            def cold():
                enter_room(adb,"http://10.0.2.2:"+str(urlsplit(guest.base).port),offline=True)
            try:
                web("login",True)
                web("download")
                subprocess.run(["docker","pause",cid],check=True,stdout=subprocess.DEVNULL)
                try:
                    cold();web("offline")
                    cold();web("resume")
                finally:
                    subprocess.run(["docker","unpause",cid],check=True,stdout=subprocess.DEVNULL)
                web("sync")
                saved=catalog(user,"video",id=film)[0]["progress"]
                assert 3900<=saved["positionMs"]<7000,saved
                print("PASS Android cold launch with fixture server paused, locally decoded and sought video, second process recovered offline position and reconnected to sync",flush=True)
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
    with instance(root,args.old_image,audio=True,videos=True) as (guest,_):
        user.base=admin.base=guest.base
        assert user.call("/audiobooks")["books"][0]["positionMs"]==600
        if args.browser:
            assert admin.call("/videos?id="+film)[0]["progress"]["positionMs"]>=4400
            assert admin.call("/audiobooks")["books"][0]["lastChapter"]=="渡口续章"
        if args.serial:
            assert user.call("/videos?id="+film)[0]["progress"]["positionMs"]>=3900
    print("PASS previous image reused the same account data and offline-synced positions",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-offline-") as directory:
        exercise(parser.parse_args(),Path(directory))
