"""Verify stable original IDs against real external moves, rescans and a restart."""
import argparse
import hashlib
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from audio_uploads import sample
from browser_session import browser_session
from notebook import Client, instance
from originals import files, scan_video, play_bytes


def exercise(root, args):
    kinds = ("books", "videos", "music", "audiobooks")
    admin_form = dict(name="馆员", password=secrets.token_urlsafe(24))
    member_form = dict(name="读者", password=secrets.token_urlsafe(24))
    for kind in kinds:
        for folder in ("甲", "乙"):
            (root/kind/folder).mkdir(parents=True)
    text = "过桥之后，抬头见山。".encode()
    video = b"\x00\x00\x00\x18ftypisom" + bytes(range(128))
    (root/"books/甲/小桥.txt").write_bytes(text)
    (root/"videos/甲/小桥.mp4").write_bytes(video)
    for kind in ("music", "audiobooks"):
        for path, duration in [("甲/第一.wav", 4), ("甲/第二.wav", 8), ("乙/第三.wav", 6)]:
            (root/kind/path).write_bytes(sample(duration))
    def scan(admin, kind):
        if kind == "videos":
            scan_video(admin)
        else:
            admin.call("/"+kind+"/scan", "POST")

    with instance(root, args.old_image, audio=True, videos=True) as (guest, container):
        code = subprocess.check_output(["docker", "exec", container, "reader-rs-server", "setup-code"], text=True).strip()
        admin = Client(guest.base, guest.call("/auth/setup","POST",dict(admin_form,code=code))["token"])
        admin.call("/users", "POST", member_form)
        reader = Client(guest.base,guest.call("/auth/login","POST",member_form)["token"])
        for kind in kinds: scan(admin,kind)
        book = files(admin,"books")["甲/小桥.txt"]["id"]
        film = files(admin,"videos")["甲/小桥.mp4"]["id"]
        reader.call("/books/"+book+"/shelf","PUT",{"on":True},204)
        reader.call("/books/"+book+"/progress","PUT",dict(page=0,offset=4,revision=0))
        reader.call("/books/"+book+"/bookmarks","POST",dict(page=0,offset=4))
        reader.call("/videos/"+film+"/progress","PUT",dict(positionMs=4100,durationMs=9000,revision=0))
        audio = {kind:files(admin,kind)["甲/第二.wav"]["id"] for kind in ("music","audiobooks")}
        reader.call("/music/lists/favorites","PUT",dict(op="add",track=audio["music"],revision=0))
        album = next(b["id"] for b in reader.call("/audiobooks")["books"] if b["title"]=="甲")
        grants = {"music":reader.call("/music/queue/play","POST",{"list":"favorites"}),
                  "audiobooks":reader.call("/audiobooks/"+album+"/play","POST")}
        players = {"music":"/music/player", "audiobooks":"/listen"}
        for kind, grant in grants.items():
            control = Client(guest.base,grant["control"])
            rev = control.call(players[kind])["progress"]["revision"]
            control.call(players[kind],"PUT",dict(chapter=audio[kind],positionMs=3200,durationMs=8000,revision=rev))

    # Replay the move on a disposable copy of the previous server's database.
    with tempfile.TemporaryDirectory(prefix="family-previous-pair-") as prior:
        baseline=Path(prior)
        for directory in ("data","books","music","audiobooks","videos"):
            shutil.copytree(root/directory,baseline/directory)
        (baseline/"audiobooks/甲/第二.wav").rename(baseline/"audiobooks/乙/换名.wav")
        with instance(baseline,args.old_image,audio=True,videos=True) as (guest,_):
            admin.base=guest.base
            scan(admin,"audiobooks")
            retained=files(admin,"audiobooks")["乙/换名.wav"]["id"]==audio["audiobooks"]
            print("Previous image kept the externally moved chapter ID:",retained,flush=True)

    with instance(root,args.image,audio=True,videos=True) as (guest,_):
        admin.base = reader.base = guest.base
        def pair(client, kind, id_, src, dest, status=200):
            return client.call("/originals/"+kind+"/pair","POST",dict(id=id_,path=src,target=dest),status)
        old = "甲/小桥.txt"
        dest = "乙/改名.txt"
        (root/"books"/old).rename(root/"books"/dest)
        (root/"books/乙/另版.txt").write_bytes("另一份正文".encode())
        pair(reader,"books",book,old,dest,403)
        pair(guest,"books",book,old,dest,401)
        pair(admin,"books",book,old,"乙/另版.txt",409)
        pair(admin,"books",book,old,"../books/乙/改名.txt",400)
        pair(admin,"books",book,old,"/改名.txt",400)
        assert pair(admin,"books",book,old,dest)["sha256"] == hashlib.sha256(text).hexdigest()
        assert pair(admin,"books",book,dest,dest)["id"] == book
        (root/"books"/old).write_bytes(text)
        pair(admin,"books",book,dest,old,409)
        scan(admin,"books")
        found = admin.call("/originals/books?"+urlencode({"q":book}))["files"]
        assert {f["path"] for f in found} == {old,dest}
        assert reader.call("/books/"+book)["offset"]==4 and book in str(reader.call("/me/bookmarks"))
        assert "乙/另版.txt" not in {f["path"] for f in found}
        print("PASS book relink, duplicate paths, separate edition, bookmark and member progress",flush=True)

        form = dict(id=film,path="甲/小桥.mp4",operation="rename")
        admin.call("/originals/videos","POST",dict(form,name="电影.txt"),400)
        admin.call("/originals/videos","POST",dict(form,name="../越界.mp4"),400)
        admin.call("/originals/videos","POST",dict(form,name="原片.mp4"))
        assert (root/"videos/甲/原片.mp4").read_bytes()==video
        scratch = root/"held.mp4"
        (root/"videos/甲/原片.mp4").rename(scratch)
        scan(admin,"videos")
        missing = admin.call("/missing-media?"+urlencode({"q":film}))["items"]
        assert [f["id"] for f in missing]==[film]
        scratch.rename(root/"videos/乙/新位置.mp4")
        assert pair(admin,"videos",film,"甲/原片.mp4","乙/新位置.mp4")["id"]==film
        scan(admin,"videos")
        assert files(admin,"videos")["乙/新位置.mp4"]["id"]==film
        grant=reader.call("/videos/"+film+"/play","POST")
        play_bytes(reader,grant["src"],video)
        movie=next(v for v in reader.call("/videos") if v["id"]==film)
        assert movie["progress"]["positionMs"]==4100
        print("PASS movie rename and missing-record relink recover streamed bytes and member position",flush=True)

        for kind in audio:
            (root/kind/"甲/第二.wav").rename(root/kind/"乙/换名.wav")
            for _ in range(2): scan(admin,kind)
            assert files(admin,kind)["乙/换名.wav"]["id"]==audio[kind]
            current_file=root/kind/"乙/换名.wav"
            changed=current_file.stat().st_mtime_ns+5_000_000_000
            os.utime(current_file,ns=(changed,changed))
            result=pair(admin,kind,audio[kind],"乙/换名.wav","乙/换名.wav")
            assert result["sha256"]==hashlib.sha256(sample(8)).hexdigest()
            grant=grants[kind]
            control=Client(guest.base,grant["control"])
            assert control.call(players[kind])["progress"]["positionMs"]==3200
            play_bytes(reader,"/api/v1/play/audio/"+grant["stream"]+"/"+audio[kind],sample(8))
        assert reader.call("/music/lists/favorites")["tracks"][0]["available"]
        print("PASS external move between two populated collections retains track/chapter ID, favorite, bytes and position",flush=True)

        kind="audiobooks"
        for path in ["甲/同音甲.wav","甲/同音乙.wav"]:
            (root/kind/path).write_bytes(sample(7))
        scan(admin,kind)
        catalog=files(admin,kind)
        first=catalog["甲/同音甲.wav"]["id"]
        second=catalog["甲/同音乙.wav"]["id"]
        (root/kind/"甲/同音甲.wav").rename(root/kind/"乙/已配对.wav")
        pair(admin,kind,first,"甲/同音甲.wav","甲/同音乙.wav",409)
        pair(admin,kind,first,"甲/同音甲.wav","乙/已配对.wav")
        scan(admin,kind)
        catalog=files(admin,kind)
        assert catalog["乙/已配对.wav"]["id"]==first and catalog["甲/同音乙.wav"]["id"]==second
        print("PASS explicit pairing of equal audio originals retains both independent IDs",flush=True)
        for name in ("副本甲.wav","副本乙.wav"):
            (root/kind/"甲"/name).write_bytes(sample(2))
        scan(admin,kind)
        copies=files(admin,kind)
        previous={copies["甲/"+name]["id"] for name in ("副本甲.wav","副本乙.wav")}
        for before,after in (("副本甲.wav","未配一.wav"),("副本乙.wav","未配二.wav")):
            (root/kind/"甲"/before).rename(root/kind/"乙"/after)
        scan(admin,kind)
        fresh=files(admin,kind)
        observed={fresh["乙/"+name]["id"] for name in ("未配一.wav","未配二.wav")}
        assert len(observed)==2 and previous.isdisjoint(observed)
        print("PASS rescanning two indistinguishable moved copies does not attach either old record",flush=True)
        if args.browser:
            (root/"books"/dest).rename(root/"books/乙/浏览器配回.txt")
            with browser_session(guest.base,root,admin_form["password"]) as run:
                assert "verified" in run(Path(__file__).with_name("file_pairing_browser.cjs"))
            assert (root/"books/乙/手机改名.txt").read_bytes()==text
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,dict(admin_form,book=book),scenario="android_file_pairing.cjs")
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")

    with instance(root,args.image,audio=True,videos=True) as (guest,_):
        admin.base=reader.base=guest.base
        for kind in ("music","audiobooks"):
            scan(admin,kind)
            assert files(admin,kind)["乙/换名.wav"]["id"]==audio[kind]
            control=Client(guest.base,grants[kind]["control"])
            assert control.call(players[kind])["progress"]["positionMs"]==3200
        assert reader.call("/books/"+book)["offset"]==4
        print("PASS restart and subsequent scans preserve pairing and personal records",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--serial")
    parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-file-pair-") as tmp:
        exercise(Path(tmp),parser.parse_args())
