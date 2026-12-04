"""Shared metadata edits through a disposable library, two accounts and a restart."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hashlib
import io
from pathlib import Path
import secrets
import sqlite3
import subprocess
import tempfile
from urllib.parse import urlencode
from zipfile import ZipFile

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, instance

BATCH="/admin/books/metadata"


def epub():
    out=io.BytesIO()
    with ZipFile(out,"w") as z:
        z.writestr("META-INF/container.xml",'<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>')
        z.writestr("book.opf",'<package><metadata><title>渡口乙卷</title><creator>原作乙</creator><subject>原件标签</subject></metadata>'
                   '<manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>')
        z.writestr("a.xhtml","<html><body><p>书页中的江水还在流动。</p></body></html>")
    return out.getvalue()


def exercise(root,args):
    books=root/"books"
    books.mkdir()
    def original(name,data):
        path=books/name
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(data)
        return hashlib.sha256(data).hexdigest()
    a=original("舟/渡口甲卷.txt",("江中有一座灯塔，轮渡正在靠岸。"*120).encode())
    b=original("舟/乙卷.epub",epub())
    original("重印/别名.txt",(books/"舟"/"渡口甲卷.txt").read_bytes())
    private=original("私藏.txt","这份只由家庭成员持有。".encode())
    for i in range(34):
        original(f"目录/样书{i:02}.txt",f"本地样本第{i}册。".encode())
    admin_login=dict(name="馆员",password=secrets.token_urlsafe(20))
    member_login=dict(name="家人",password=secrets.token_urlsafe(20))
    with instance(root,args.old_image or args.image) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(admin_login,code=code))["token"])
        admin.call("/users","POST",member_login)
        reader=Client(guest.base,guest.call("/auth/login","POST",member_login)["token"])
        admin.call("/books/scan","POST")
        def route(id): return "/books/"+id
        def metadata(id): return admin.call(route(id)+"/metadata")
        def single(id,changes):
            return admin.call(route(id)+"/metadata","PATCH",dict(revision=metadata(id)["revision"],changes=changes))
        single(a,dict(author="原先甲",tags=["甲标签"]))
        assert metadata(b)["fields"]["author"]=="原作乙"
        reader.call(route(a)+"/shelf","PUT",dict(on=True),204)
        reader.call(route(a)+"/progress","PUT",dict(page=0,offset=3,revision=0))
        reader.call(route(a)+"/bookmarks","POST",dict(page=0,offset=3))
        reader.call(route(a)+"/annotations","POST",dict(page=0,offset=0,endOffset=2,quote="江中",color="amber",note="家人笔记",tags=["私记"]))
    # Represent an already acquired private OPDS book in the stopped fixture.
    src=books/"私藏.txt"
    dst=books/".reader-acquired"/(private+".txt")
    dst.parent.mkdir(exist_ok=True)
    src.rename(dst)
    with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("UPDATE locations SET path=? WHERE book=?",(dst.relative_to(books).as_posix(),private))
        db.execute("INSERT INTO opds_owners SELECT ?,id FROM users WHERE name=?",(private,member_login["name"]))
        db.commit()
    def preview(body):return admin.call(BATCH+"/preview","POST",body)
    def confirm(body):return dict(body,preview=preview(body)["preview"])
    def apply(body,status=200):return admin.call(BATCH+"/apply","POST",body,status)
    with instance(root,args.image) as (guest,_):
        admin.base=reader.base=guest.base
        proposal=dict(books=[b,a],changes=dict(series="江岸丛书",publisher="海港书馆"),
                      tagEdit=dict(mode="add",values=["共读","共读"]),seriesStart=3)
        guest.call(BATCH,status=401)
        for endpoint in ["","/preview","/apply"]:
            reader.call(BATCH+endpoint,"POST" if endpoint else "GET",proposal if endpoint else None,403)
        assert reader.call(route(private)+"/metadata")["fields"]["title"]=="私藏"
        rows=admin.call(BATCH)
        assert rows["next"] and not any(i["id"]==private for i in rows["items"])
        assert not admin.call(BATCH+"?"+urlencode({"q":"私藏"}))["items"]
        matches=admin.call(BATCH+"?"+urlencode({"q":"舟/"}))["items"]
        assert {entry["id"] for entry in matches}=={a,b}
        alias=admin.call(BATCH+"?"+urlencode({"q":"重印/别名"}))["items"]
        assert [(row["id"],row["path"]) for row in alias]==[(a,"重印/别名.txt")]
        one=admin.call(BATCH+"?"+urlencode({"q":"样书"}))
        two=admin.call(BATCH+"?"+urlencode({"q":"样书","offset":one["next"]}))
        assert len({v["id"] for v in one["items"]+two["items"]})==34 and two["next"] is None
        admin.call(BATCH+"/preview","POST",dict(proposal,books=[a,private]),404)
        admin.call(BATCH+"/preview","POST",dict(proposal,books=[a,a]),400)
        admin.call(BATCH+"/preview","POST",dict(proposal,changes=dict(unknown="x")),400)
        admin.call(BATCH+"/preview","POST",dict(proposal,changes=dict(tags=[])),400)
        def records():
            details=reader.call(route(a))
            return details["page"],details["offset"],reader.call("/me/bookmarks?book="+a),reader.call("/me/annotations?book="+a),details["shelf"]
        prior=records()
        assert prior[:2]==(0,3) and "家人笔记" in str(prior[3])
        admin.call(BATCH+"/preview","POST",dict(proposal,books=[str(i) for i in range(101)]),400)
        old=[metadata(id) for id in (b,a)]
        plan=preview(proposal)
        assert old==[metadata(id) for id in (b,a)] and plan["changed"]==2
        assert [i["changes"]["seriesIndex"]["after"] for i in plan["items"]]==[3,4]
        assert [i["changes"]["tags"]["after"] for i in plan["items"]]==[["原件标签","共读"],["甲标签","共读"]]
        # A single-book editor changes the LAST book after preview. Neither proposed write may land.
        single(a,dict(description="另一位管理员刚补充"))
        apply(dict(proposal,preview=plan["preview"]),409)
        assert metadata(b)==old[0] and metadata(a)["fields"].get("series") is None
        req=confirm(proposal)
        apply(dict(req,books=[a,b]),409)
        assert apply(req)["changed"]==2
        saved=[metadata(id) for id in (b,a)]
        assert apply(req)["current"] and saved==[metadata(id) for id in (b,a)]
        assert saved[1]["fields"]["description"]=="另一位管理员刚补充"
        assert preview(proposal)["changed"]==0
        # Two overlapping sets preview the same revisions. Only one may win.
        proposals=[confirm(dict(books=[a,b],changes={"language":lang})) for lang in ["中文","汉语"]]
        def race(req):
            try:return apply(req)["changed"]
            except AssertionError as e:
                assert e.args[0][1]==409
                return 0
        with ThreadPoolExecutor(max_workers=2) as pool: assert sorted(pool.map(race,proposals))==[0,2]
        assert metadata(a)["fields"]["language"]==metadata(b)["fields"]["language"]
        # An already-full per-book tag list aborts the entire operation during planning.
        single(a,dict(tags=[str(i) for i in range(64)]))
        admin.call(BATCH+"/preview","POST",dict(books=[b,a],tagEdit=dict(mode="add",values=["再加"])),400)
        assert metadata(b)["fields"]["tags"]==["原件标签","共读"]
        apply(confirm(dict(books=[a,b],changes=dict(author="共同作者",tags=["合集"]))))
        apply(confirm(dict(books=[a,b],changes=dict(author=None,tags=None))))
        assert metadata(b)["fields"]["author"]=="原作乙" and metadata(b)["fields"]["tags"]==["原件标签"]
        assert "author" not in metadata(a)["overrides"]
        apply(confirm(dict(books=[a,b],tagEdit=dict(mode="remove",values=["原件标签"]))))
        assert metadata(b)["fields"]["tags"]==[] and "tags" not in metadata(a)["overrides"]
        assert "原件标签" not in [tag for row in reader.call("/books") if row["id"]==b for tag in row["metadata"].get("tags",[])]
        assert records()==prior
        assert hashlib.sha256((books/"舟"/"渡口甲卷.txt").read_bytes()).hexdigest()==a
        assert hashlib.sha256((books/"舟"/"乙卷.epub").read_bytes()).hexdigest()==b
        if args.browser:
            with browser_session(guest.base,root,admin_login["password"]) as run:
                run(Path(__file__).with_name("batch_book_metadata_browser.cjs"))
            assert all(metadata(id)["fields"]["publisher"]=="手机尺寸书馆" for id in [a,b])
            print("PASS browser selection across searches, conflict, renewed preview and commit",flush=True)
        if args.apk:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,admin_login,scenario="android_batch_metadata.cjs")
            finally: adb("shell","am","force-stop","dev.readerrs.app")
            assert all(metadata(id)["fields"]["publisher"]=="家庭藏书室" for id in [a,b])
            print("PASS installed Android WebView selection, per-book preview and commit",flush=True)
        persisted=[metadata(id) for id in [a,b]]
    with instance(root,args.image) as (guest,_):
        admin.base=reader.base=guest.base
        assert [metadata(id) for id in [a,b]]==persisted and records()==prior
        search=reader.call("/library-search?"+urlencode(dict(q="江岸丛书",kind="books")))
        assert all(id in str(search) for id in [a,b])
    print("PASS shared-only selection, preview, revision race, retry, tag operations, numbering, original values, unchanged personal records and restart",flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--image",required=True)
    p.add_argument("--old-image")
    p.add_argument("--browser",action="store_true")
    p.add_argument("--apk",type=Path)
    p.add_argument("--adb",default="adb")
    p.add_argument("--serial")
    with tempfile.TemporaryDirectory(prefix="family-batch-") as directory:
        exercise(Path(directory),p.parse_args())
