"""Upload generated audio through a disposable Docker library and an optional Android file picker."""
import argparse
import hashlib
import io
import secrets
import subprocess
import tempfile
import time
import wave
from pathlib import Path
from urllib.request import Request

from android_session import install_emulator_apk, run_webview, tap_control
from notebook import Client, HTTP, instance


def sample(seconds=1,rate=8000):
    buf=io.BytesIO()
    with wave.open(buf,"wb") as snd:
        snd.setparams((1,2,rate,0,"NONE","PCM"))
        snd.writeframes((b"\x10\x00\xf0\xff"*(seconds*rate//2)))
    return buf.getvalue()


def exercise(args,folder):
    login={"name":"馆员","password":secrets.token_urlsafe(24)}
    with instance(folder,args.image,audio=True) as (guest,container):
        code=subprocess.check_output(["docker","exec",container,"reader-rs-server","setup-code"],text=True).strip()
        client=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        member={"name":"家人","password":secrets.token_urlsafe(24)}
        client.call("/users","POST",member)
        user=Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        data=sample(48,48000)
        base="/audio-uploads"
        spec=dict(music=False,folder="渡口",name="第10章.wav",size=len(data),sha256=hashlib.sha256(data).hexdigest())
        guest.call(base,status=401)
        user.call(base,"POST",spec,403)
        client.call(base,"POST",dict(spec,folder="../outside"),400)
        task=client.call(base,"POST",spec)
        target=base+"/"+task["id"]
        chunk=task["chunkSize"]
        client.call(target+"?offset=0","PUT",data[:chunk])
        client.call(target+"?offset=0","PUT",data[:12],409)
        client.call(target+"/finish","POST",status=409)
        subprocess.run(["docker","restart",container],check=True,stdout=subprocess.DEVNULL)
        address=subprocess.check_output(["docker","port",container,"5890/tcp"],text=True).strip()
        guest.base=user.base=client.base="http://"+address
        for _ in range(80):
            try:
                guest.call("/health")
                break
            except OSError:
                time.sleep(.15)
        resumed=client.call(base,"POST",spec)
        assert resumed["id"]==task["id"] and resumed["received"]==chunk
        client.call(target+"?offset="+str(chunk),"PUT",data[chunk:])
        for _ in range(2):assert client.call(target+"/finish","POST")["state"]=="published"
        client.call(target,"DELETE",status=409)
        def send(name,raw,music=False):
            req=dict(spec,music=music,folder="唱片" if music else "渡口",name=name,size=len(raw),sha256=hashlib.sha256(raw).hexdigest())
            task=client.call(base,"POST",req)
            url=base+"/"+task["id"]
            client.call(url+"?offset=0","PUT",raw)
            return url
        chapter=sample(2)
        client.call(send("第2章.wav",chapter)+"/finish","POST")
        client.call(send("歌曲.wav",chapter,True)+"/finish","POST")
        invalid=send("损坏.wav",b"invalid audio"*60)
        client.call(invalid+"/finish","POST",status=400)
        client.call(invalid,"DELETE",status=204)
        assert not (folder/"audiobooks"/".family-inbox"/"渡口"/"损坏.wav").exists()
        client.call("/audiobooks/scan","POST")
        client.call("/music/scan","POST")
        assert not client.call(base)
        assert client.call(base,"POST",spec)["state"]=="complete"
        client.call(base,"POST",dict(spec,sha256="0"*64),409)
        book,=user.call("/audiobooks")["books"]
        album,=user.call("/music/albums")["albums"]
        assert book["title"]=="渡口" and book["chapters"]==2 and album["tracks"]==1
        for item,path,titles in ((book,"/audiobooks/",["第2章","第10章"]),(album,"/music/albums/",["歌曲"])):
            grant=user.call(path+item["id"]+"/play","POST")
            plan=Client(user.base,grant["control"]).call("/listen")["chapters"]
            assert [c["title"] for c in plan]==titles
            for c in plan:
                req=Request(user.base+"/api/v1/play/audio/"+grant["stream"]+"/"+c["id"],headers={"Range":"bytes=0-43"})
                with HTTP.open(req) as r:
                    assert r.status==206 and r.read()==(data if c["title"]=="第10章" else chapter)[:44]
        assert (folder/"audiobooks"/".family-inbox"/"渡口"/"第10章.wav").read_bytes()==data
        print("PASS resumable audio after server restart, protected inboxes, groups, chapter order, collision, permissions, invalid file cleanup and playback ranges",flush=True)
        if args.serial:
            phone(args,client,login,folder)


def phone(args,client,login,folder):
    adb=install_emulator_apk(args)
    nonce=secrets.token_hex(3)
    try:
        for kind,group in (("Music","手机唱片"),("Book","手机听书")):
            stem="family-"+kind.lower()+"-"+nonce
            names=[stem+"-1.wav"]
            if kind=="Book":names.append(stem+"-2.wav")
            for i,name in enumerate(names):
                local=folder/name
                local.write_bytes(sample(12+i))
                device="/sdcard/Download/"+name
                adb("push",str(local),device)
                adb("shell","am","broadcast","-a","android.intent.action.MEDIA_SCANNER_SCAN_FILE","-d","file://"+device)
            def web(mode,enter=False):
                run_webview(args,adb,client.base,dict(login,names=names,group=group),scenario="android_audio_upload.cjs",
                            enter=enter,extra_args=(mode+kind,))
            web("pick",enter=kind=="Music")
            tap_control(adb,"content-desc","Show roots")
            tap_control(adb,"text","Downloads")
            tap_control(adb,"content-desc","Search")
            adb("shell","input","text",stem)
            adb("shell","input","keyevent","KEYCODE_ENTER")
            for i,name in enumerate(names):
                tap_control(adb,"text",name,resource="android:id/title",long_press=len(names)>1 and i==0)
            if len(names)>1:tap_control(adb,"resource-id","com.android.documentsui:id/action_menu_select")
            web("upload")
            end=time.monotonic()+25
            while time.monotonic()<end:
                state=adb("shell","dumpsys","media_session")
                if "dev.readerrs.app" in state and "PLAYING(3)" in state and stem in state:break
                time.sleep(.3)
            else:raise AssertionError("Android player did not start the uploaded item")
            for name in names:
                directory="music" if kind=="Music" else "audiobooks"
                assert (folder/directory/".family-inbox"/group/name).read_bytes()==(folder/name).read_bytes()
            adb("shell","input","keyevent","KEYCODE_BACK")
            print("PASS Android system picker, "+group+", indexed originals and native playback",flush=True)
    finally:
        adb("shell","am","force-stop","dev.readerrs.app")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--serial")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--adb",default="adb")
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="family-audio-upload-") as directory:
        exercise(args,Path(directory))
