"""Run offline narration with generated content, a paused fixture server and a dedicated emulator."""
import argparse
import json
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
from urllib.parse import urlencode, urlsplit

from android_session import enter_room, install_emulator_apk, run_webview
from notebook import Client, instance


def exercise(args, folder):
    login = {"name":"读者", "password":secrets.token_urlsafe(24)}
    adb = install_emulator_apk(args)
    with instance(folder,args.image) as (guest,container):
        code = subprocess.check_output(["docker","exec",container,"reader-rs-server","setup-code"],text=True).strip()
        client = Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        text = "𠮷渡。山上有一条小路。江水沿着河岸缓缓流过。"*350
        book = client.call("/books?"+urlencode({"name":"江上.txt"}),"POST",text.encode())["id"]
        target = "/books/"+book
        client.call(target+"/shelf","PUT",{"on":True},204)
        client.call(target+"/corrections","PUT",dict(action="save",revision=0,item=dict(
            page=0,offset=0,endOffset=2,quote="𠮷渡",replacement="行舟")))

        def web(mode, enter=False):
            return run_webview(args,adb,guest.base,dict(login,book=book),scenario="android_download_speech.cjs",
                               enter=enter,extra_args=(mode,))

        def cold():
            enter_room(adb,"http://10.0.2.2:"+str(urlsplit(guest.base).port),offline=True)

        web("download",True)
        subprocess.run(["docker","pause",container],check=True,stdout=subprocess.DEVNULL)
        try:
            cold()
            web("play")
            cold()
            checkpoint = json.loads(web("recover").strip().splitlines()[-1])
        finally:
            subprocess.run(["docker","unpause",container],check=True,stdout=subprocess.DEVNULL)
        server = client.call(target)
        assert server["offset"]==0
        web("sync")
        remote = client.call(target)
        assert (remote["page"],remote["offset"])==(checkpoint["page"],checkpoint["offset"])
        now=int(time.time()*1000)
        total=client.call("/me/activity/summary","POST",dict(edges=[now-600_000,now+2000],kinds=["reading"]))
        assert total["buckets"][0]>1000
        # The second device reads ahead while the phone has an unsent narration position.
        subprocess.run(["docker","pause",container],check=True,stdout=subprocess.DEVNULL)
        try:
            cold()
            web("play")
            cold()
            other_checkpoint=json.loads(web("recover").strip().splitlines()[-1])
        finally:
            subprocess.run(["docker","unpause",container],check=True,stdout=subprocess.DEVNULL)
        client.call(target+"/progress","PUT",dict(page=0,offset=1,revision=remote["revision"]))
        web("conflict")
        final=client.call(target)
        assert (final["page"],final["offset"])==(other_checkpoint["page"],other_checkpoint["offset"])
        print("PASS alternate device progress preserved until explicit choice of the phone's checkpoint")
        print("PASS downloaded text, force-stop recovery and reconnect to matching server position and reading statistics")

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--apk",type=Path,required=True)
    parser.add_argument("--serial",required=True)
    parser.add_argument("--adb",default="adb")
    with tempfile.TemporaryDirectory(prefix="family-download-speech-") as folder:
        exercise(parser.parse_args(),Path(folder))
