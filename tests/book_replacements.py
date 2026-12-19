"""Cross-edition anchors and personal data through real, disposable book libraries."""
import argparse
from contextlib import closing, contextmanager
import hashlib
import json
from pathlib import Path
import secrets
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
import zipfile
import zlib

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, instance

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_72 import rollback


def add_note(user, book, page, offset, quote, note):
    return user.call(book+"/annotations", "POST", dict(page=page, offset=offset,
        endOffset=offset+len(quote), quote=quote, color="blue", tags=["渡口"], note=note))


def epub(path, paragraphs):
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("META-INF/container.xml", '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>')
        z.writestr("book.opf", '<package><metadata><title>海港</title></metadata><manifest>'+
            ''.join(f'<item id="s{i}" href="{i}.xhtml" media-type="application/xhtml+xml"/>' for i in range(len(paragraphs)))+
            '</manifest><spine>'+''.join(f'<itemref idref="s{i}"/>' for i in range(len(paragraphs)))+'</spine></package>')
        for i, paragraph in enumerate(paragraphs):
            z.writestr(f"{i}.xhtml", "<html><body><p>"+paragraph+"</p></body></html>")


def comic(path, shades):
    def chunk(kind, data):
        return struct.pack(">I",len(data))+kind+data+struct.pack(">I",zlib.crc32(kind+data))
    with zipfile.ZipFile(path,"w") as archive:
        for i, shade in enumerate(shades):
            header=struct.pack(">IIBBBBB",1,1,8,0,0,0,0)
            png=bytes.fromhex("89504e470d0a1a0a")+chunk(b"IHDR",header)+chunk(b"IDAT",zlib.compress(bytes([0,shade])))+chunk(b"IEND",b"")
            archive.writestr(f"{i+1:02}.png",png)
    return dict(id=hashlib.sha256(path.read_bytes()).hexdigest(),path=path.name)


@contextmanager
def server(args, root, *, initial=False):
    if args.host:
        from windows_comic_upgrade import windows_host
        with windows_host(root, args.host, setup=initial) as pair:
            yield pair
        return
    image = (args.old_image or args.image) if initial else args.image
    with instance(root, image) as (guest, cid):
        code = subprocess.check_output(
            ["docker", "exec", cid, "reader-rs-server", "setup-code"], text=True
        ).strip() if initial else None
        yield guest, code


def run(args, base):
    root = base/"initial"
    books = root/"books"
    books.mkdir(parents=True)
    phrase = "𠮷字印在蓝色船票上"
    unique = "春天的江水沿着两岸的堤坝安静流淌。船上的女孩从包里拿出了一张小小的船票。"+phrase+"，她还记得第一次来这里的时候。"
    ambiguous = "潮起潮落，山海之间这段文字在新版中出现两遍。"
    removed = "星光照亮了已经废弃的古渡口，这段在新书中删去。"
    src = books/"旧版.txt"
    dst = books/"新版.epub"
    src.write_text("第一章 相逢\n"+unique+"\n第二章 潮水\n"+ambiguous+"\n第三章 旧渡\n"+removed, encoding="utf8")
    epub(dst, [ambiguous, "新版增补了这一段。"+unique, ambiguous])
    old, new = [dict(id=hashlib.sha256(p.read_bytes()).hexdigest(),path=p.name) for p in (src,dst)]
    O,N = ["/books/"+f["id"] for f in (old,new)]
    selection = dict(old=old,new=new)
    panels = dict(old=comic(books/"原画册.cbz",[10,40]),new=comic(books/"修订画册.cbz",[40,10,10]))
    login = dict(name="馆员",password=secrets.token_urlsafe(24))
    member = dict(name="读者",password=secrets.token_urlsafe(24))
    with server(args, root, initial=True) as (guest,code):
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",member)
        reader=Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        admin.call("/books/scan","POST")
        panel_path="/books/"+panels["old"]["id"]
        for index in range(2):
            reader.call(panel_path+"/bookmarks","POST",dict(page=index,offset=0))
        reader.call(panel_path+"/progress","PUT",dict(page=1,offset=0,revision=0))
        old_text=reader.call(O+"/pages/0")["text"]
        old_pos=old_text.index(phrase)
        new_text=reader.call(N+"/pages/1")["text"]
        new_pos=new_text.index(phrase)
        for who in (admin,reader):
            who.call(O+"/shelf","PUT",dict(on=True),204)
            who.call(O+"/progress","PUT",dict(page=0,offset=old_pos,revision=0))
            who.call(O+"/bookmarks","POST",dict(page=0,offset=old_pos))
            add_note(who,O,0,old_pos,phrase,"私密记录"+str(who is admin))
        reader.call(O+"/progress","PUT",dict(page=0,offset=old_pos+1,revision=1))
        for i,quote in [(1,ambiguous),(2,removed)]:
            add_note(reader,O,i,reader.call(O+f"/pages/{i}")["text"].index(quote),quote,"保留旧版")
        admin.call(N+"/progress","PUT",dict(page=2,offset=0,revision=0))
        add_note(admin,N,1,new_pos,phrase,"已有新版笔记")
        admin.call(N+"/review","PUT",dict(body="已有书评",revision=0))
        admin.call(O+"/review","PUT",dict(body="旧版书评",revision=0))
    api="/book-replacements/"
    with server(args, root) as (guest,_):
        admin.base=reader.base=guest.base
        layouts=admin.call(api+"preview","POST",panels)
        assert layouts["counts"]["bookmark"]["copy"]==layouts["counts"]["bookmark"]["ambiguous"]==1
        admin.call(api+"apply","POST",dict(panels,token=layouts["token"]))
        panel_target="/books/"+panels["new"]["id"]
        assert reader.call(panel_target)["page"]==0 and reader.call(panel_target+"/progress/history")[0]["revision"]==1
        print("PASS reordered CBZ page identity and repeated images",flush=True)
        for name in ["preview","apply","archive"]:
            args_=dict(selection,token="invalid")
            guest.call(api+name,"POST",args_,401)
            reader.call(api+name,"POST",args_,403)
        admin.call(api+"preview","POST",dict(old=old,new=old),400)
        admin.call(api+"preview","POST",dict(old=old,new=dict(new,path="不可用.epub")),409)
        preview=admin.call(api+"preview","POST",selection)
        assert "私密" not in json.dumps(preview,ensure_ascii=False)
        reader.call(O+"/review","PUT",dict(body="私密书评",revision=0))
        admin.call(api+"apply","POST",dict(selection,token=preview["token"]),409)
        preview=admin.call(api+"preview","POST",selection)
        counts=preview["counts"]
        assert counts["annotation"]==dict(copy=1,existing=1,missing=1,ambiguous=1,handled=0,oldOnly=0),counts
        assert counts["progress"]["copy"]==counts["progress"]["existing"]==1
        confirm=dict(selection,token=preview["token"])
        done=admin.call(api+"apply","POST",confirm)
        assert done==admin.call(api+"apply","POST",confirm) and done["applied"]
        notes=lambda who,book: who.call("/me/annotations?book="+book["id"])["items"]
        assert notes(admin,new)[0]["note"]=="已有新版笔记" and admin.call(N)["page"]==2
        assert admin.call(N+"/review")["body"]=="已有书评"
        note,=notes(reader,new)
        assert (note["offset"],note["endOffset"],note["page"],note["quote"],note["note"],note["tags"])==(new_pos,new_pos+len(phrase),1,phrase,"私密记录False",["渡口"])
        assert len(notes(reader,old))==3 and reader.call(N+"/review")["body"]=="私密书评"
        visits=reader.call(N+"/progress/history")
        assert [(v["page"],v["offset"]) for v in visits]==[(1,new_pos+1),(1,new_pos)]
        assert reader.call(N)["offset"]==new_pos+1
        reader.call("/me/annotations/"+str(note["id"])+"?revision=1","DELETE",status=204)
        again=admin.call(api+"preview","POST",selection)
        assert again["counts"]["annotation"]["handled"]==2
        admin.call(api+"apply","POST",dict(selection,token=again["token"]))
        assert notes(reader,new)==[]
        # A new reading position after the migration blocks recycling with an older receipt.
        reader.call(O+"/progress","PUT",dict(page=0,offset=old_pos+2,revision=2))
        admin.call(api+"archive","POST",confirm,409)
        fresh=admin.call(api+"preview","POST",selection)
        confirm=dict(selection,token=fresh["token"])
        admin.call(api+"apply","POST",confirm)
        job=admin.call(api+"archive","POST",confirm)["id"]
        assert admin.call(api+"archive","POST",confirm)["id"]==job and not src.exists()
        assert hashlib.sha256((books/".family-trash"/job).read_bytes()).hexdigest()==old["id"]
        admin.call("/original-jobs/"+job,"POST",dict(operation="restore"))
        admin.call(api+"archive","POST",confirm,409)
        assert hashlib.sha256(src.read_bytes()).hexdigest()==old["id"]
        assert reader.call(N)["offset"]==new_pos+1 and reader.call(O)["offset"]==old_pos+2
        print("PASS TXT to reordered EPUB, Unicode anchors, ambiguous and removed passages, personal conflicts, stale confirmation, retry, bin and restore",flush=True)
        if args.browser:
            (root/"旧版.txt").write_text("第一章 新印本\n这里有另一份校订。"+unique,encoding="utf8")
            with browser_session(guest.base,root,login["password"]) as check:
                assert "restored" in check(Path(__file__).with_name("book_replacements_browser.cjs"))
            alternatives=list(books.glob("*txt"))
            assert len(alternatives)==2 and src.read_bytes()!=(root/"旧版.txt").read_bytes()
            uploaded=hashlib.sha256((root/"旧版.txt").read_bytes()).hexdigest()
            assert reader.call("/books/"+uploaded)["offset"]==reader.call("/books/"+uploaded+"/pages/0")["text"].index(phrase)+2
            print("PASS browser same-name file upload, preview, migration, recycle and restoration",flush=True)
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,login,scenario="android_book_replacements.cjs")
                print("PASS installed Android app chose an indexed edition and completed migration",flush=True)
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
    if args.rollback:
        previous=base/"rollback"
        rollback(root/"data"/"reader.sqlite3",previous/"data")
        shutil.copytree(books,previous/"books")
        subprocess.run(["docker","run","--rm","--network","none","--user","0","--entrypoint","chown","--mount",
            f"type=bind,source={(previous/'data').resolve()},target=/db",args.image,"-R","10001:10001","/db"],check=True)
        with instance(previous,args.old_image) as (guest,_):
            reader.base=guest.base
            assert reader.call(N)["offset"]==new_pos+1
        root=previous
    with server(args, root) as (guest,_):
        admin.base=reader.base=guest.base
        assert admin.call(api+"apply","POST",confirm)["applied"]
        assert reader.call(N+"/progress","PUT",dict(page=1,offset=new_pos+2,revision=2))["revision"]==3
    with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db:
        assert db.execute("PRAGMA integrity_check").fetchall()==[("ok",)]
        assert not db.execute("PRAGMA foreign_key_check").fetchone()
        assert db.execute("SELECT count(*) FROM bookmarks WHERE book=?",[new["id"]]).fetchone()==(2,)
        assert db.execute("SELECT count(*) FROM shelf WHERE book=?",[new["id"]]).fetchone()==(2,)
    print("PASS restart or rollback/re-upgrade, persistent migration receipts and continued reading",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host",type=Path,help="Use an isolated packaged Windows Host for both restarts")
    parser.add_argument("--image")
    parser.add_argument("--old-image")
    parser.add_argument("--rollback",action="store_true")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    args = parser.parse_args()
    if args.host:
        if args.rollback or args.image or args.old_image:
            parser.error("--host is a standalone restart test. Image upgrades and rollback use Docker.")
    elif not args.image or not args.old_image:
        parser.error("Provide --host or both --image and --old-image")
    with tempfile.TemporaryDirectory(prefix="family-editions-") as tmp:
        run(args, Path(tmp))
