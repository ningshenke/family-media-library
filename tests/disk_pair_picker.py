"""Pair real moved files from a mounted directory, before scanning their new locations."""
import argparse
from pathlib import Path
import secrets
import subprocess
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from audio_uploads import sample
from browser_session import browser_session
from notebook import Client, instance
from originals import files, play_bytes, scan_video
from scanned_file_pairing import claim


def browse(client, kind, record, folder="", status=200, **filters):
    params=dict(id=record["id"], path=record["path"], folder=folder, **filters)
    return client.call("/originals/"+kind+"/disk-files?"+urlencode(params),status=status)


def exercise(root,args):
    login=dict(name="馆员",password=secrets.token_urlsafe(24))
    family=dict(name="读者",password=secrets.token_urlsafe(24))
    text="薄雾散去，小舟穿过石桥。".encode()
    video=b"\x00\x00\x00\x18ftypisom"+bytes(range(128))
    originals={"books":("小桥.txt",text),"videos":("小桥.mp4",video),
               "music":("小桥.wav",sample(8)),"audiobooks":("小桥.wav",sample(5))}
    directory="新归档/冬 & 雨"
    records={}
    selected={}
    for kind,(name,data) in originals.items():
        folder=root/kind/"原目录";folder.mkdir(parents=True)
        (folder/name).write_bytes(data)
    # Adjacent records keep both collections distinct after the ambiguous move.
    for path,seconds in [("旧册/甲.wav",6),("旧册/乙.wav",6),("旧册/序.wav",2),("双份/序.wav",3)]:
        target=root/"audiobooks"/path;target.parent.mkdir(exist_ok=True)
        target.write_bytes(sample(seconds))

    with instance(root,args.old_image,audio=True,videos=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",family)
        reader=Client(guest.base,guest.call("/auth/login","POST",family)["token"])
        admin.call("/settings/book-uploads","PUT",{"memberUpload":True})
        for kind,(name,_) in originals.items():
            if kind=="videos":scan_video(admin)
            else:admin.call("/"+kind+"/scan","POST")
            records[kind]=files(admin,kind)["原目录/"+name]
        book_id=records["books"]["id"]
        reader.call("/books/"+book_id+"/shelf","PUT",{"on":True},204)
        reader.call("/books/"+book_id+"/progress","PUT",dict(page=0,offset=3,revision=0))
        reader.call("/books/"+book_id+"/bookmarks","POST",dict(page=0,offset=3))
        film_id=records["videos"]["id"]
        reader.call("/videos/"+film_id+"/progress","PUT",dict(positionMs=3400,durationMs=8000,revision=0))
        old=files(admin,"audiobooks")["旧册/甲.wav"]
        for a,b in [("甲.wav","新甲.wav"),("乙.wav","新乙.wav")]:
            (root/"audiobooks/旧册"/a).rename(root/"audiobooks/双份"/b)
        admin.call("/audiobooks/scan","POST")
        other=files(admin,"audiobooks")["双份/新甲.wav"]
        assert other["id"]!=old["id"]

    for kind,(name,data) in originals.items():
        parent=(".family-inbox/" if kind=="music" else "")+directory
        (root/kind/parent).mkdir(parents=True)
        new=parent+"/舟 #1"+Path(name).suffix.upper()
        (root/kind/"原目录"/name).rename(root/kind/new)
        (root/kind/"原目录").rmdir()
        selected[kind]=new
        (root/kind/parent/"不相关.nfo").write_text("fixture",encoding="utf8")
        (root/kind/parent/("不同内容"+Path(name).suffix)).write_bytes(b"other")
        (root/kind/parent/".private").mkdir()
    folder=root/"books"/directory
    for i in range(83):
        (folder/f"卷{i:03}.txt").write_bytes(str(i).encode())

    with instance(root,args.image,audio=True,videos=True) as (guest,_):
        admin.base=reader.base=guest.base
        for kind,record in records.items():
            browse(guest,kind,record,status=401)
            browse(reader,kind,record,status=403)
            parent,name=selected[kind].rsplit("/",1)
            top=browse(admin,kind,record)["entries"]
            assert all(not f["name"].startswith(".") or (kind in ("music","audiobooks") and f["name"]==".family-inbox") for f in top)
            page=browse(admin,kind,record,parent)
            entries=list(page["entries"])
            while page["next"]:
                page=browse(admin,kind,record,parent,after=page["next"])
                entries.extend(page["entries"])
            names=[e["name"] for e in entries]
            assert names==sorted(set(names)) and len(names)==(85 if kind=="books" else 2),names
            row,=browse(admin,kind,record,parent,q="舟 #")["entries"]
            assert row["name"]==name and row["size"]==len(originals[kind][1]) and not row["indexed"] and not row["replace"]
            assert record["path"] in files(admin,kind) and selected[kind] not in files(admin,kind)
            claim(admin,kind,record,parent+"/不同内容"+Path(name).suffix.lower(),status=409)
            assert record["path"] in files(admin,kind)
            if (kind=="books" and args.browser) or (kind=="music" and args.serial):
                continue
            claim(admin,kind,record,selected[kind])
        # The existing upload permission grants folder selection, separately from admin file browsing.
        assert reader.call("/upload-directories/books")["children"]
        conflict=browse(admin,"audiobooks",old,"双份",q="新甲")["entries"][0]
        assert conflict["indexed"] and conflict["replace"]["id"]==other["id"]
        claim(admin,"audiobooks",old,"双份/新甲.wav",status=409)
        claim(admin,"audiobooks",old,"双份/新甲.wav",replace=conflict["replace"])
        print("PASS all four libraries, paged and filtered disk entries, unindexed files, occupied IDs and member privacy",flush=True)

        if args.browser:
            with browser_session(guest.base,root,login["password"]) as run:
                assert "paired" in run(Path(__file__).with_name("disk_pair_picker_browser.cjs"))
            print("PASS Edge selected a moved original from 85 files and reused the directory dialog to move it",flush=True)
            selected["books"]="舟 #1.TXT"
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,dict(login,source=records["music"]["path"]),
                            scenario="android_disk_pair_picker.cjs")
            finally:adb("shell","am","force-stop","dev.readerrs.app")
        for kind,record in records.items():
            assert files(admin,kind)[selected[kind]]["id"]==record["id"]
            assert (root/kind/selected[kind]).read_bytes()==originals[kind][1]

    with instance(root,args.image,audio=True,videos=True) as (guest,_):
        reader.base=admin.base=guest.base
        for kind,record in records.items():
            if kind=="videos":scan_video(admin)
            else:admin.call("/"+kind+"/scan","POST")
            # Pagination is by path, so search for the ID when many books share a folder.
            rows=admin.call("/originals/"+kind+"?"+urlencode({"q":record["id"]}))["files"]
            assert selected[kind] in [r["path"] for r in rows]
        assert reader.call("/books/"+book_id)["offset"]==3
        assert book_id in str(reader.call("/me/bookmarks"))
        movie=next(v for v in reader.call("/videos") if v["id"]==film_id)
        assert movie["progress"]["positionMs"]==3400
        play_bytes(reader,reader.call("/videos/"+film_id+"/play","POST")["src"],video)
        print("PASS restart and rescan retain the four original IDs, book location, bookmark and movie playback",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-disk-picker-") as tmp:
        exercise(Path(tmp),parser.parse_args())
