"""Verify book-scoped native narration, corrected text, conflicts, locked playback and resume."""
import argparse
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.parse import urlencode
from xml.etree import ElementTree

from android_session import install_emulator_apk, run_webview
from notebook import Client, instance
import subprocess


def wait(get, predicate, description, timeout=35):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        value=get()
        if predicate(value): return value
        time.sleep(.3)
    raise AssertionError("Timed out waiting for "+description)


def native(args, reader, book, login):
    adb=install_emulator_apk(args)
    def current():
        state=reader.call("/books/"+book)
        return state["page"],state["offset"],state["revision"]
    starting_revision=current()[2]
    def web(data,mode,enter):
        run_webview(args,adb,reader.base,data,scenario="android_narration.cjs",enter=enter,extra_args=(mode,))
    web(login,"start",True)
    initial=wait(current,lambda x:x[2]>starting_revision,"TTS advancing to a new sentence")
    adb("shell","input","keyevent","KEYCODE_SLEEP")
    locked=wait(current,lambda x:x[2]>=initial[2]+2,"two new locked-screen sentence positions")
    adb("shell","cmd","media_session","dispatch","pause")
    time.sleep(1)
    paused=current()
    time.sleep(4)
    assert current()==paused
    summary=reader.call("/me/activity/summary","POST",dict(edges=[0,1],kinds=["reading"]))
    assert summary["buckets"]==[0]
    now=int(time.time()*1000)
    observed=reader.call("/me/activity/summary","POST",dict(edges=[now-600_000,now+1000],kinds=["reading"]))
    assert observed["buckets"][0]>1000
    adb("shell","cmd","media_session","dispatch","play")
    resumed=wait(current,lambda x:x[2]>paused[2],"resumed TTS position")
    adb("shell","input","keyevent","KEYCODE_WAKEUP")
    adb("shell","wm","dismiss-keyguard")
    adb("shell","cmd","media_session","dispatch","pause")
    time.sleep(.5)
    before=current()
    tree=adb("exec-out","uiautomator","dump","/dev/tty")
    start,end=tree.find("<hierarchy"),tree.rfind("</hierarchy>")+len("</hierarchy>")
    button=next(n for n in ElementTree.fromstring(tree[start:end]).iter("node") if n.get("text")=="返回原文")
    x,y,r,b=map(int,re.findall(r"\d+",button.get("bounds")))
    adb("shell","input","tap",str((x+r)//2),str((y+b)//2))
    wait(lambda:adb("shell","dumpsys","activity","activities"),lambda s:any("ReadingActivity" in v and "ResumedActivity" in v for v in s.splitlines()),"return to book")
    assert current()==before
    web({"position":before[:2]},"returned",False)
    wait(current,lambda x:x[2]>before[2],"second session started")
    adb("shell","am","force-stop","dev.readerrs.app")
    stopped=current()
    web({"position":stopped[:2]},"recover",True)
    assert current()==stopped
    print("PASS native utterances while locked, media pause/resume, reading time, return to rendered text and cold recovery",flush=True)


def exercise(args,tmp):
    login=dict(name="读者",password=secrets.token_urlsafe(24))
    with instance(tmp,args.image) as (guest,container):
        code=subprocess.check_output(["docker","exec",container,"reader-rs-server","setup-code"],text=True).strip()
        reader=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        raw="𠮷渡。山上有一条小路。江水沿着河岸缓缓流过。"*200
        book=reader.call("/books?"+urlencode({"name":"山行.txt"}),"POST",raw.encode())["id"]
        target="/books/"+book
        reader.call(target+"/shelf","PUT",dict(on=True),204)
        start=dict(page=0,offset=0,revision=0,correctionRevision=0)
        g=reader.call(target+"/narration","POST",start)
        scoped=Client(guest.base,g["control"])
        scoped.call("/me",status=401)
        def passage(c,revision=0,client=scoped):
            return client.call("/narration/passage","POST",dict(cursor=c,revision=revision))
        part=passage(g["cursor"])
        assert part["text"]=="𠮷渡。" and part["next"]==dict(page=0,viewOffset=3),part
        assert passage(part["next"])["text"]=="山上有一条小路。"
        saved=scoped.call("/narration/position","PUT",dict(at=part["at"],revision=0))
        assert scoped.call("/narration/position","PUT",dict(at=part["at"],revision=0))==saved
        scoped.call("/narration/passage","POST",dict(cursor=part["next"],revision=0),409)
        start["revision"]=saved["revision"]
        ch=reader.call(target+"/narration","POST",dict(start,until=dict(page=0,offset=2)))
        limited=Client(guest.base,ch["control"])
        one=passage(ch["cursor"],start["revision"],limited)
        assert one["text"]=="𠮷渡" and passage(one["next"],start["revision"],limited)=={"next":None}
        scoped.call("/narration/passage","POST",dict(cursor=g["cursor"],revision=start["revision"]),401)
        second=Client(guest.base,guest.call("/auth/login","POST",login)["token"])
        trial=second.call(target+"/narration","POST",start)
        second.call("/auth/logout","POST",status=204)
        Client(guest.base,trial["control"]).call("/narration/passage","POST",dict(cursor=trial["cursor"],revision=start["revision"]),401)
        if args.serial:native(args,reader,book,login)
        detail=reader.call(target)
        start["revision"]=detail["revision"]
        unchanged=reader.call(target+"/narration","POST",start)
        edit=dict(page=0,offset=0,endOffset=2,quote="𠮷渡",replacement="行舟出发")
        changed=reader.call(target+"/corrections","PUT",dict(action="save",revision=0,item=edit))
        Client(guest.base,unchanged["control"]).call("/narration/passage","POST",dict(cursor=unchanged["cursor"],revision=start["revision"]),409)
        fresh=reader.call(target+"/narration","POST",dict(start,correctionRevision=changed["revision"]))
        speaker=Client(guest.base,fresh["control"])
        first=passage(fresh["cursor"],start["revision"],speaker)
        assert first["text"]=="行舟出发。" and first["next"]["viewOffset"]==5
        following=passage(first["next"],start["revision"],speaker)
        assert following["at"]==dict(page=0,offset=3)
        reader.call(target+"/progress","PUT",dict(page=0,offset=6,revision=start["revision"]))
        speaker.call("/narration/position","PUT",dict(at=first["at"],revision=start["revision"]),409)
        print("PASS corrected text, original character position and concurrent reading device")
        print("PASS scoped access, Unicode cursor, chapter boundary, idempotent checkpoint, conflict and logout")

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--serial")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--adb",default="adb")
    args=parser.parse_args()
    if args.serial and not args.apk:parser.error("--apk required for emulator verification")
    with tempfile.TemporaryDirectory(prefix="family-narration-") as folder:exercise(args,Path(folder))
