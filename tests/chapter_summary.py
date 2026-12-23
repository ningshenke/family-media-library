"""Summarize generated chapters across pages, personal headings, devices, restarts and downgrade."""
import argparse
import io
import sqlite3
from contextlib import closing
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import secrets
import sys
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from music_lists import until
from notebook import Client, instance
from openlist import docker
from reading_ai import model

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_94 import rollback
from rollback_to_0_95 import rollback as to_095
from rollback_to_0_96 import rollback as to_096

FIRST = "段名·启航"
LAST = "灯塔亮起，小船抵达月湾。"
LONG = FIRST+"\n𠮷在岸边看见小船。慢总结\n"+"\n".join(
    f"第{i:03}笔观测，"+("水面倒映月光，船身穿过涟漪。" * 4) for i in range(140)
)+"\n"+LAST
SECOND = "段名·果篮\n老船长打开果篮，发现满满一篮苹果。"
THIRD = "段名·归家\n下一章的黄雨伞。"
TEXT = LONG+"\n"+SECOND+"\n"+THIRD


def epub_sample():
    data=io.BytesIO()
    field_notes="".join(f"第{i}次观测时，退潮露出了礁石。守塔人记下还能通航的水道，向经过的小船摇旗示意，等潮水上涨才让船驶近岸边。" for i in range(36))
    with zipfile.ZipFile(data,"w") as archive:
        archive.writestr("mimetype","application/epub+zip")
        archive.writestr("META-INF/container.xml",'<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        archive.writestr("book.opf",'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">sample-tide</dc:identifier><dc:title>波光手记</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>')
        for name,title,body in (("a","航线记录","帆船离开东港。"),("b","潮汐观察",field_notes+"最终，守塔人用新航标圈出了浅滩上的礁石。")):
            archive.writestr(name+".xhtml",'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>'+title+'</title></head><body><h1>'+title+'</h1><p>'+body+'</p></body></html>')
    return data.getvalue()


def exercise(root, args):
    admin_auth=dict(name="馆员",password=secrets.token_urlsafe(20))
    family_auth=dict(name="家人",password=secrets.token_urlsafe(20))
    secret=secrets.token_urlsafe(24)
    endpoint="http://127.0.0.1:5129/chat"
    setting="/settings/reading-ai"
    with instance(root,args.old_image) as (guest,box):
        code=docker("exec",box,"reader-rs-server","setup-code").decode().strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(admin_auth,code=code))["token"])
        admin.call("/users","POST",family_auth)
        member=Client(guest.base,guest.call("/auth/login","POST",family_auth)["token"])
        book=admin.call("/books?"+urlencode({"name":"测试航记.txt"}),"POST",TEXT.encode())["id"]
        edition=admin.call("/books?"+urlencode({"name":"波光手记.epub"}),"POST",epub_sample())["id"]
        admin.call("/books/"+edition+"/shelf","PUT",{"on":True},204)
        path="/books/"+book
        for client in (admin,member):
            client.call(path+"/shelf","PUT",{"on":True},204)
        old=admin.call(setting)
        initial=admin.call(setting,"PUT",dict(revision=old["revision"],enabled=True,endpoint=endpoint,model="sample",
                   key=secret,memberLimit=100,instanceLimit=400))
        selection=dict(page=0,offset=0,endOffset=len(FIRST),quote=FIRST,action="explain",revision=initial["revision"])
        with model(box,secret):
            old_answer=admin.call(path+"/assist","POST",selection)["answer"]
        admin.call(path+"/txt-layout","PUT",dict(prefix="段名",revision=0))
    with instance(root,args.image) as (guest,box), model(box,secret) as stats:
        admin.base=member.base=guest.base
        route=path+"/chapter-summary"
        def configure(**updates):
            prev=admin.call(setting)
            return admin.call(setting,"PUT",{k:v for k,v in prev.items() if k!="hasKey"}|updates)
        def head(chapter,layout=1):
            return dict(page=chapter["page"],offset=chapter["offset"],layout=layout)
        def preview(client,h,status=200,**fields):
            return client.call(route+"?"+urlencode(h|fields),status=status)
        def node(client,h,d,level,index,status=200):
            return client.call(route,"POST",h|dict(id=d["chapter"]["id"],revision=d["service"]["revision"],
                                         level=level,index=index),status,timeout=85)
        toc=admin.call(path)["txtLayout"]["chapters"]
        assert [c["title"] for c in toc]==[FIRST,"段名·果篮","段名·归家"]
        first,second,third=map(head,toc)
        assert second["page"]==third["page"] and second["offset"]<third["offset"]
        assert admin.call(setting)["enabled"] and not admin.call(setting)["allowChapters"]
        previous=admin.call(path+"/assist","POST",selection)
        assert previous["cached"] and previous["answer"]==old_answer and stats()["count"]==0
        preview(admin,first,403)
        preview(guest,first,401)
        member.call(setting,status=403)
        # An older settings client may save the existing selection-only configuration.
        cfg=admin.call(setting)
        admin.call(setting,"PUT",{k:v for k,v in cfg.items() if k not in ("hasKey","allowChapters")})
        assert admin.call(setting)["allowChapters"] is False
        configure(allowChapters=True)
        d=preview(admin,first)
        parts=d["chapter"]["parts"]
        assert parts>=5 and len(d["chapter"]["layers"])>=3
        chunks=[preview(admin,first,id=d["chapter"]["id"],part=i)["passage"] for i in range(parts)]
        assert all(0<len(s)<=1600 for s in chunks)
        assert sum(map(len,chunks))==d["chapter"]["characters"]
        flatten=lambda text:"".join(text.split())
        assert flatten("".join(chunks))==flatten(LONG)
        epath="/books/"+edition
        toc_epub=admin.call(epath)["toc"]
        assert len(toc_epub)==2
        for item,wanted,other in zip(toc_epub,["帆船离开东港","退潮露出了礁石"],["退潮露出了礁石","帆船离开东港"]):
            result=admin.call(epath+"/chapter-summary?"+urlencode(dict(page=item["page"],offset=0,layout=0)))
            assert wanted in result["passage"] and other not in result["passage"]
        short=preview(admin,second)
        assert flatten(short["passage"])==flatten(SECOND)
        assert preview(admin,third)["passage"].endswith("下一章的黄雨伞。")
        assert stats()["count"]==0 and short["saved"] is None
        preview(member,first,409)
        member.call(path+"/txt-layout","PUT",dict(prefix="段名",revision=0))
        node(member,first,d,0,0,409)
        node(admin,first,d,1,0,409)
        node(admin,first,d,20,0,400)
        # Model sees only the previewed first part. Revoking entire-chapter permission mid-call prevents delivery and caching.
        with ThreadPoolExecutor() as pool:
            future=pool.submit(node,admin,first,d,0,0,403)
            until(lambda:stats()["count"]>0,"first part sent")
            configure(allowChapters=False)
            future.result()
        assert stats()["last"]=={"passage":chunks[0]}
        configure(allowChapters=True)
        d=preview(admin,first)
        count=stats()["count"]
        reply=None
        for level,size in enumerate(d["chapter"]["layers"]):
            for index in range(size):
                reply=node(admin,first,d,level,index)
                if level==0:
                    assert stats()["last"]=={"passage":chunks[index]}
        assert reply and LAST in reply["answer"] and "黄雨伞" not in reply["answer"]
        assert stats()["count"]-count==d["chapter"]["calls"]
        assert preview(admin,first)["saved"]==reply["answer"]
        assert preview(member,first)["saved"] is None
        assert node(admin,first,d,0,0)["cached"]
        admin.call(path+"/txt-layout/undo","POST",dict(revision=1))
        node(admin,first,d,0,0,409)
        restored=admin.call(path+"/txt-layout","PUT",dict(prefix="段名",revision=2))
        first,second=(head(c,restored["revision"]) for c in (toc[0],toc[1]))
        if args.model_endpoint:
            configure(endpoint=args.model_endpoint,key="",model="family-test")
            short=preview(admin,second)
            answer=node(admin,second,short,0,0)["answer"]
            assert "苹果" in answer,answer
            second_spine=dict(page=toc_epub[1]["page"],offset=0,layout=0)
            edition_route=epath+"/chapter-summary"
            real=admin.call(edition_route+"?"+urlencode(second_spine))
            assert real["chapter"]["parts"]>1
            for level,size in enumerate(real["chapter"]["layers"]):
                for index in range(size):
                    payload=second_spine|dict(id=real["chapter"]["id"],revision=real["service"]["revision"],level=level,index=index)
                    reply=admin.call(edition_route,"POST",payload,timeout=85)
            assert "礁石" in reply["answer"],reply["answer"]
            print("PASS real local model summarized the short text and combined multiple EPUB passages into a chapter summary about the reef",flush=True)
        configure(endpoint=endpoint,key=secret,model="sample")
        print("PASS upgrade opt-in, personal same-page boundaries, full long chapter, separate household caches, quota accounting, hierarchical merge and revocation",flush=True)
        if args.browser:
            with browser_session(guest.base,root,admin_auth["password"]) as run:
                assert "chapter" in run(Path(__file__).with_name("chapter_summary_browser.cjs"))
            notes=admin.call("/me/annotations")["items"]
            assert len(notes)==1 and LAST in notes[0]["note"] and notes[0]["quote"].startswith(FIRST)
            other_session=Client(guest.base,guest.call("/auth/login","POST",admin_auth)["token"])
            count=stats()["count"]
            assert LAST in preview(other_session,first)["saved"] and stats()["count"]==count
            print("PASS Edge preview, stop/resume, anchored summary, EPUB publishing view and retrieval in a second login without a model request",flush=True)
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,family_auth,"android_chapter_summary.cjs")
                notes=member.call("/me/annotations")["items"]
                assert len(notes)==1 and "苹果" in notes[0]["note"] and "黄雨伞" not in notes[0]["note"]
                print("PASS installed Android app opened the personal short chapter and saved its own summary",flush=True)
            finally: adb("shell","am","force-stop","dev.readerrs.app")
    with instance(root,args.image) as (guest,_):
        admin.base=guest.base
        if args.browser: assert LAST in preview(admin,first)["saved"]
    old=root/"downgrade"
    source=root/"data"/"reader.sqlite3"
    with closing(sqlite3.connect(source.as_uri()+"?mode=ro",uri=True)) as db:
        version=db.execute("PRAGMA user_version").fetchone()[0]
    if version in (60,61,62,63,64,65,66,67,68,69,70,71,72,73):
        source=to_096(source,root/"schema59"); version=59
    if version==59: source=to_095(source,root/"intermediate")
    rollback(source,old/"data")
    with instance(old,args.old_image) as (guest,_):
        admin.base=guest.base
        assert admin.call(setting)["enabled"] and admin.call(setting)["hasKey"]
        if args.browser: assert LAST in admin.call("/me/annotations")["items"][0]["note"]
        admin.call(route,status=404)
    with instance(old,args.image) as (guest,_):
        admin.base=guest.base
        assert not admin.call(setting)["allowChapters"]
    print("PASS restart, downgrade with selection service and saved notes, re-upgrade with chapter permission off",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--model-endpoint")
    with tempfile.TemporaryDirectory(prefix="family-chapter-summary-") as tmp:
        exercise(Path(tmp),parser.parse_args())
