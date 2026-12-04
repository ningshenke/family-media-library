"""Assertions shared by the generated OpenList media fixture and its real clients."""
import time
from notebook import Client
from android_session import run_webview
from music_lists import until


def summary(client, edges, kinds=("music","audiobook","video"), users=False):
    return client.call("/me/activity/summary","POST",
                       dict(edges=edges,kinds=kinds,users=users,works=True))


def recent(client, since, kind):
    return sum(summary(client,[since,int(time.time()*1000)+1],[kind])["buckets"])


def accounting(admin, member, song, film, path):
    identity=member.call("/offline/identity")
    assert identity["nasActivityVersion"]==1
    owner=f'{identity["instance"]}/{identity["account"]}'
    midnight=(int(time.time()*1000)//86400000-1)*86400000
    edges=[midnight-10000,midnight,midnight+10000]
    album="nas/"+song["collectionId"]
    movie="nas/"+film["collectionId"]
    piece=dict(start=midnight-3000,end=midnight+2000)
    listen=member.call(path+"/files/"+song["id"]+"/listen","POST",{"autoNext":True})
    control=Client(member.base,listen["control"])
    assert control.call("/nas/listen")["nasActivityVersion"]==1
    control.call("/nas/listen/activity","PUT",dict(spans=[piece]))
    Client(member.base,listen["stream"]).call("/nas/listen/activity","PUT",dict(spans=[piece]),404)
    def send(entries):
        return member.call("/me/activity","PUT",dict(owner=owner,entries=entries))
    entries=[dict(piece,kind="music",work=album),dict(start=midnight+1000,end=midnight+4000,kind="video",work=movie)]
    assert send(entries)["nasActivityVersion"]==1 and send(entries)["unavailable"]==0
    control.call("/nas/listen/activity","PUT",dict(spans=[piece]))
    assert send([dict(piece,kind="video",work=album),dict(piece,kind="reading",work=movie)])["unavailable"]==2
    member.call("/me/activity","PUT",dict(owner=owner+"0",entries=entries),409)
    first=summary(member,edges)
    assert first["buckets"]==[3000,4000] and {w["id"]:w["ms"] for w in first["works"]}=={album:5000,movie:3000},first
    overview=summary(admin,edges,users=True)
    assert not overview["works"] and overview["buckets"]==[0,0] and max(u["ms"] for u in overview["users"])==7000
    member.call("/me/activity/summary","POST",dict(edges=edges,kinds=["music"],users=True),403)
    kind_path=path+"/works/"+song["collectionId"]+"/audio-kind"
    admin.call(kind_path,"PUT",{"kind":"audiobook"},204)
    assert send([dict(start=midnight+7500,end=midnight+8500,kind="music",work=album)])["unavailable"]==0
    assert summary(member,edges,["audiobook"])["works"][0]["ms"]==1000
    admin.call(kind_path,"PUT",{"kind":None},204)
    print("PASS midnight split, overlapping devices and repeated batches, native grant scope, role isolation and reclassification",flush=True)
    def revoked():
        reply=send(entries)
        assert reply["unavailable"]==2 and reply["deferredNas"]==[0,1]
        result=summary(member,edges)
        assert result["buckets"]==[3000,5000] and all(w["title"]=="已不可访问的家庭存储作品" for w in result["works"])
        control.call("/nas/listen/activity","PUT",dict(spans=[piece]),404)
    return revoked


def online_audio(args,adb,guest,login,client):
    run_webview(args,adb,guest.base,login,"android_nas_activity.cjs")
    def active(state):
        return any("package=dev.readerrs.app" in s and state in s and "江畔朗读.wav" in s
                   for s in adb("shell","dumpsys","media_session").split("ownerPid="))
    until(lambda:active("PLAYING(3)"),"online native NAS playback",20)
    adb("shell","input","keyevent","KEYCODE_SLEEP")
    try:
        since=int(time.time()*1000)
        until(lambda:recent(client,since,"music")>=4000,"screen-off time in remote account calendar",24)
        adb("shell","cmd","media_session","dispatch","pause")
        until(lambda:active("PAUSED(2)"),"native pause",10)
        paused=int(time.time()*1000)+300
        time.sleep(2)
        assert recent(client,paused,"music")==0
    finally:
        adb("shell","input","keyevent","KEYCODE_WAKEUP")
        adb("shell","wm","dismiss-keyguard")
    print("PASS streamed native NAS audio accrued wall-clock time with screen off and stopped on pause",flush=True)
