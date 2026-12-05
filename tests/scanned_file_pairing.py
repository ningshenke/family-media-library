"""Reclaim identical, already-indexed audio copies and observe both accounts' records."""
import argparse
from contextlib import closing
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from audio_uploads import sample
from browser_session import browser_session
from notebook import Client, instance
from originals import files, play_bytes
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_107 import rollback
from rollback_to_0_96 import rollback as rollback_096


def matches(client, kind, entry, status=200, after=""):
    q=urlencode(dict(id=entry["id"], path=entry["path"], after=after))
    return client.call("/originals/"+kind+"/pair-candidates?"+q,status=status)


def replacement(review, dest):
    item=next(i for i in review["items"] if i["path"]==dest)
    return dict(id=item["id"],revision=item["revision"],sourceRevision=review["sourceRevision"])


def claim(client, kind, src, dest, replace=None, status=200):
    return client.call("/originals/"+kind+"/pair","POST",dict(id=src["id"],path=src["path"],target=dest,replace=replace),status)


def position(room, member, kind, entry, seconds):
    if kind=="music":
        member.call("/music/lists/favorites","PUT",dict(op="add",track=entry["id"],revision=0))
        grant=member.call("/music/queue/play","POST",{"list":"favorites"})
        endpoint="/music/player"
    else:
        group=entry["path"].split("/")[0]
        album=next(i for i in member.call("/audiobooks")["books"] if i["title"]==group)
        grant=member.call("/audiobooks/"+album["id"]+"/play","POST")
        endpoint="/listen"
    ctrl=Client(room,grant["control"])
    revision=ctrl.call(endpoint)["progress"]["revision"]
    ctrl.call(endpoint,"PUT",dict(chapter=entry["id"],positionMs=seconds*1000,durationMs=8000,revision=revision))
    return grant


def restored(base, member, kind, item, grant, seconds):
    endpoint="/music/player" if kind=="music" else "/listen"
    state=Client(base,grant["control"]).call(endpoint)["progress"]
    assert state["chapter"]==item["id"] and state["positionMs"]==seconds*1000,state
    if kind=="music":
        tracks=member.call("/music/lists/favorites")["tracks"]
        assert [t["id"] for t in tracks if t["available"]]==[item["id"]]
    play_bytes(member,"/api/v1/play/audio/"+grant["stream"]+"/"+item["id"],sample(8))


def exercise(tmp,args):
    root=tmp/"library";root.mkdir()
    kinds=("music","audiobooks")
    src,dest="旧册/第一.wav","归档/换名一.wav"
    data=sample(8)
    for kind in kinds:
        for name,body in [(src,data),("旧册/第二.wav",data),("旧册/序.wav",sample(3)),("归档/终.wav",sample(5))]:
            p=root/kind/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(body)
    login=dict(name="馆员",password=secrets.token_urlsafe(24))
    family=dict(name="家人",password=secrets.token_urlsafe(24))
    old,new,first,second={},{},{},{}
    with instance(root,args.old_image,audio=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",family)
        reader=Client(guest.base,guest.call("/auth/login","POST",family)["token"])
        for kind in kinds:
            admin.call("/"+kind+"/scan","POST")
            old[kind]=files(admin,kind)[src]
            first[kind]=position(guest.base,reader,kind,old[kind],3)
            (root/kind/src).rename(root/kind/dest)
            (root/kind/"旧册/第二.wav").rename(root/kind/"归档/换名二.wav")
            admin.call("/"+kind+"/scan","POST")
            new[kind]=files(admin,kind)[dest]
            assert new[kind]["id"]!=old[kind]["id"]
            second[kind]=position(guest.base,admin,kind,new[kind],6)
            claim(admin,kind,old[kind],dest,status=409)
    print("PASS 0.107 reproduces an occupied-ID conflict on both libraries",flush=True)

    with instance(root,args.image,audio=True) as (guest,_):
        admin.base=reader.base=guest.base
        for kind in kinds:
            entry=old[kind];path=root/kind/dest
            matches(guest,kind,entry,401);matches(reader,kind,entry,403)
            review=matches(admin,kind,entry)
            assert {i["path"] for i in review["items"]}=={dest,"归档/换名二.wav"}
            assert not matches(admin,kind,entry,after="归档/换名二.wav")["items"]
            choice=replacement(review,dest)
            claim(reader,kind,entry,dest,choice,403)
            claim(admin,kind,entry,dest,status=409)
            claim(admin,kind,entry,dest,dict(choice,revision=choice["revision"]+1),409)
            claim(admin,kind,entry,dest,dict(choice,id="stale"),409)
            path.write_bytes(sample(7));claim(admin,kind,entry,dest,choice,409);path.write_bytes(data)
            assert files(admin,kind)[dest]["id"]==new[kind]["id"]
            # No writes to the read-only host library during an ID handover.
            stamp=path.stat().st_mtime_ns
            assert claim(admin,kind,entry,dest,choice)["id"]==entry["id"]
            assert claim(admin,kind,entry,dest,choice)["id"]==entry["id"]
            assert path.stat().st_mtime_ns==stamp and path.read_bytes()==data
            admin.call("/"+kind+"/scan","POST")
            restored(guest.base,reader,kind,entry,first[kind],3)
            inactive=admin.call("/missing-media?"+urlencode({"q":new[kind]["id"]}))["items"]
            assert [(i["id"],i["path"]) for i in inactive]==[(new[kind]["id"],dest)]
            reverse=replacement(matches(admin,kind,new[kind]),dest)
            claim(admin,kind,new[kind],dest,reverse)
            restored(guest.base,admin,kind,new[kind],second[kind],6)
            # Old review is stale even though the same ID now owns the path again.
            missing=dict(entry,path=dest)
            claim(admin,kind,missing,dest,choice,409)
            current=replacement(matches(admin,kind,missing),dest)
            claim(admin,kind,missing,dest,current)
            # Max ambiguity: both now remember this path; neither is available for one scan.
            held=tmp/("hold-"+kind+".wav");path.rename(held);admin.call("/"+kind+"/scan","POST")
            held.rename(path);admin.call("/"+kind+"/scan","POST")
            assert files(admin,kind)[dest]["id"]==entry["id"]
            restored(guest.base,reader,kind,entry,first[kind],3)
        print("PASS both members recover their original positions in either direction; stale reviews, content changes and access checks protect each pairing",flush=True)
        # Give the displaced song its own physical copy. Both original accounts can now play.
        other="归档/复本.wav"
        (root/"music"/other).write_bytes(data)
        claim(admin,"music",new["music"],other)
        admin.call("/music/scan","POST")
        restored(guest.base,reader,"music",old["music"],first["music"],3)
        restored(guest.base,admin,"music",new["music"],second["music"],6)
        # Large duplicate sets paginate without hiding a match or showing the same path twice.
        copies=root/"music/其他副本";copies.mkdir()
        for n in range(32):
            (copies/f"拷贝{n:02}.wav").write_bytes(data)
        admin.call("/music/scan","POST")
        absent=admin.call("/missing-media?"+urlencode({"kind":"music","q":"旧册/第二.wav"}))["items"]
        entry,=absent
        page=matches(admin,"music",entry)
        assert page["more"] and len(page["items"])==30
        tail=matches(admin,"music",entry,after=page["items"][-1]["path"])
        paths=[f["path"] for f in page["items"]+tail["items"]]
        assert not tail["more"] and paths==sorted(set(paths)) and len(paths)==35
        print("PASS all 35 matching originals across successive pages",flush=True)
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as run:
                assert "reviewed" in run(Path(__file__).with_name("scanned_file_pairing_browser.cjs"))
            assert files(admin,"audiobooks")[dest]["id"]==new["audiobooks"]["id"]
            restored(guest.base,admin,"audiobooks",new["audiobooks"],second["audiobooks"],6)
        if args.serial:
            if not args.browser:
                kind="audiobooks"
                claim(admin,kind,new[kind],dest,replacement(matches(admin,kind,new[kind]),dest))
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,dict(login,missing=old["audiobooks"]["id"],target=dest),
                            scenario="android_scanned_file_pairing.cjs")
                assert files(admin,"audiobooks")[dest]["id"]==old["audiobooks"]["id"]
            finally: adb("shell","am","force-stop","dev.readerrs.app")
    with instance(root,args.image,audio=True) as (guest,_):
        admin.base=reader.base=guest.base
        for kind in kinds: admin.call("/"+kind+"/scan","POST")
        restored(guest.base,admin,"music",new["music"],second["music"],6)
        restored(guest.base,reader,"music",old["music"],first["music"],3)
        current_chapter=files(admin,"audiobooks")[dest]["id"]
        assert (root/"audiobooks"/dest).read_bytes()==data
    prior=tmp/"rollback";prior.mkdir()
    rollback(root/"data/reader.sqlite3",prior/"data")
    for kind in kinds:shutil.copytree(root/kind,prior/kind)
    with instance(prior,args.old_image,audio=True) as (guest,_):
        admin.base=reader.base=guest.base
        restored(guest.base,admin,"music",new["music"],second["music"],6)
        restored(guest.base,reader,"music",old["music"],first["music"],3)
    with instance(prior,args.image,audio=True) as (guest,_):
        admin.base=reader.base=guest.base
        for kind in kinds:admin.call("/"+kind+"/scan","POST")
        restored(guest.base,admin,"music",new["music"],second["music"],6)
        restored(guest.base,reader,"music",old["music"],first["music"],3)
        restored_path=prior/"audiobooks"/dest
        held=tmp/"paused.wav"
        restored_path.rename(held);admin.call("/audiobooks/scan","POST")
        held.rename(restored_path);admin.call("/audiobooks/scan","POST")
        assert files(admin,"audiobooks")[dest]["id"]==current_chapter
    legacy=rollback_096(root/"data/reader.sqlite3",tmp/"schema59")
    with closing(sqlite3.connect(legacy)) as db:
        assert db.execute("PRAGMA user_version").fetchone()==(59,)
        assert not db.execute("SELECT 1 FROM sqlite_schema WHERE name='audio_pair_decisions'").fetchone()
    print("PASS both tracks playable after restart, 0.107 database rollback and re-upgrade",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--serial")
    parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-pair-decisions-") as tmp:
        exercise(Path(tmp),parser.parse_args())
