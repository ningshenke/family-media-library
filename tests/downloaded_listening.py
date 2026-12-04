"""Exercise native Media3 against downloaded audio with the isolated fixture server paused."""
import argparse
import json
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
import time
from urllib.parse import urlsplit

from android_session import enter_room,install_emulator_apk,run_webview,tap_control
from audio_uploads import sample
from music_lists import until
from notebook import Client,instance


def exercise(args,root):
    for folder,title,seconds in [("audiobooks/海上","第一章",95),("audiobooks/海上","第二章",155),("music/灯塔","归途",40)]:
        target=root/folder/(title+".wav")
        target.parent.mkdir(parents=True,exist_ok=True)
        target.write_bytes(sample(seconds,rate=16000))
    login=dict(name="馆员",password=secrets.token_urlsafe(24))
    member=dict(name="家人",password=secrets.token_urlsafe(24))
    with instance(root,args.image,audio=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        user=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        user.call("/users","POST",member)
        for kind in ["music","audiobooks"]:user.call("/"+kind+"/scan","POST")
        # The dedicated emulator can install a lower debug version with -d while keeping existing packages intact.
        adb=install_emulator_apk(args)
        if args.previous_apk:
            assert "Success" in adb("install","-r","-d",str(args.previous_apk.resolve()))
        def web(mode,enter=False):
            return run_webview(args,adb,guest.base,login,scenario="android_downloaded_listening.cjs",enter=enter,extra_args=(mode,))
        def cold():
            enter_room(adb,"http://10.0.2.2:"+str(urlsplit(guest.base).port),offline=True)
        def state():
            data=adb("shell","dumpsys","media_session")
            return next((s for s in data.split("ownerPid=") if "package=dev.readerrs.app" in s and "state=PlaybackState" in s),"")
        def matches(title,playing):
            s=state()
            return ("PLAYING(3)" if playing else "PAUSED(2)") in s and any(title in line and "description=" in line for line in s.splitlines())
        def dispatch(op):
            adb("shell","cmd","media_session","dispatch",op)
        def wake():
            adb("shell","input","keyevent","KEYCODE_WAKEUP")
            adb("shell","wm","dismiss-keyguard")
        try:
            web("login",True);web("download")
            if args.previous_apk:adb=install_emulator_apk(args)
            subprocess.run(["docker","pause",cid],check=True,stdout=subprocess.DEVNULL)
            try:
                cold();web("start")
                until(lambda:matches("第一章",True),"locally decoded native audiobook",35)
                assert "dev.readerrs.app" in adb("shell","dumpsys","audio")
                # Emulator-injected incoming call occupies telephony audio focus locally.
                number="5550107"
                adb("emu","gsm","call",number)
                try:
                    until(lambda:"mCallState=1" in adb("shell","dumpsys","telephony.registry"),"simulated incoming call")
                    until(lambda:"AudioFocus_For_Phone_Ring_And_Calls" in adb("shell","dumpsys","audio").split("Audio Focus stack entries")[-1].split("No external focus policy")[0],"telephony acquired audio focus")
                    until(lambda:matches("第一章",False),"native pause during competing telephone audio focus",15)
                finally:
                    adb("emu","gsm","cancel",number)
                until(lambda:"mCallState=0" in adb("shell","dumpsys","telephony.registry"),"ring released")
                dispatch("play");until(lambda:matches("第一章",True),"resume after local simulated call")
                print("PASS incoming-call focus pause and resume",flush=True)
                notifications=adb("shell","dumpsys","notification")
                assert any("pkg=dev.readerrs.app" in record and "MediaStyle" in record for record in notifications.split("NotificationRecord("))
                adb("shell","input","keyevent","KEYCODE_HOME")
                adb("shell","input","keyevent","KEYCODE_SLEEP")
                dispatch("pause");until(lambda:matches("第一章",False),"lock-screen pause")
                dispatch("play");until(lambda:matches("第一章",True),"lock-screen resume")
                dispatch("next");until(lambda:matches("第二章",True),"lock-screen next")
                wake()
                adb("shell","am","start","-W","-n","dev.readerrs.app/.MainActivity")
                # An existing MediaSession can be opened from its notification. A cold launch tests the
                # saved chapter without relying on a live service or the network.
                dispatch("pause")
                cold();web("resume");until(lambda:matches("第二章",True),"recovered second chapter")
                dispatch("pause");until(lambda:matches("第二章",False),"pause before editing jump time")
                tap_control(adb,"text","跳转到时间")
                tap_control(adb,"content-desc","指定播放时间")
                adb("shell","input","text","112")
                tap_control(adb,"text","跳转")
                dispatch("play")
                until(lambda: matches("第二章",True) and re.search(r"position=(11[2-9]|12[0-9])\d{3}",state()),"seek across multiple stored chunks")
                dispatch("pause")
                adb("shell","input","keyevent","KEYCODE_BACK")
                checkpoint=json.loads(web("checkpoint").strip().splitlines()[-1])
                cold();web("resume");until(lambda:matches("第二章",True),"cold recovery after seek")
                until(lambda:bool(re.search(r"position=(11[2-9]|12[0-9])\d{3}",state())),"restored actual playback position")
                dispatch("pause");adb("shell","input","keyevent","KEYCODE_BACK")
                checkpoint=json.loads(web("checkpoint").strip().splitlines()[-1])
            finally:
                subprocess.run(["docker","unpause",cid],check=True,stdout=subprocess.DEVNULL)
            book=user.call("/audiobooks")["books"][0]
            assert book["positionMs"] is None
            web("sync")
            saved=user.call("/audiobooks")["books"][0]
            assert saved["lastChapter"]=="第二章" and abs(saved["positionMs"]-checkpoint["positionMs"])<1000,saved
            now=int(time.time()*1000)
            stats=user.call("/me/activity/summary","POST",dict(edges=[now-600000,now+2000],kinds=["audiobook"]))
            assert stats["buckets"][0]>500
            print("PASS frozen server, Media3 decoding, notification, Home/lock controls, next chapter, multi-chunk seek, cold resume and synced position/listening time",flush=True)
            web("music")
            until(lambda:matches("归途",True),"native downloaded music")
            adb("shell","input","keyevent","KEYCODE_BACK")
            web("logout")
            until(lambda:not matches("归途",True),"logout stops a buffered offline track")
            run_webview(args,adb,guest.base,member,scenario="android_downloaded_listening.cjs",extra_args=("login",))
            run_webview(args,adb,guest.base,member,scenario="android_downloaded_listening.cjs",enter=False,extra_args=("empty",))
            print("PASS native downloaded music, sign-out revocation and second account cannot see the first account downloads",flush=True)
        finally:
            wake();adb("shell","am","force-stop","dev.readerrs.app")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--apk",type=Path,required=True)
    parser.add_argument("--previous-apk",type=Path)
    parser.add_argument("--serial",required=True)
    parser.add_argument("--adb",default="adb")
    with tempfile.TemporaryDirectory(prefix="family-listen-") as directory:
        exercise(parser.parse_args(),Path(directory))
