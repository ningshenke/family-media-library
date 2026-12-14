"""Verify publisher TOC anchors against imported text, model input, notes and downloaded books."""
import argparse
from io import BytesIO
from pathlib import Path
import secrets
import shutil
import sqlite3
from contextlib import closing
import sys
import tempfile
from urllib.parse import quote, urlencode
from zipfile import ZipFile

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from chapter_summary import epub_sample
from notebook import Client, instance
from openlist import docker
from reading_ai import model

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_95 import rollback
from rollback_to_0_96 import rollback as to_096

LABELS=["航海篇","进港","清点","分账","返航篇"]
TARGETS=["voyage.xhtml#dock","voyage.xhtml#dock","voyage.xhtml#"+quote("果篮"),"voyage.xhtml#accounts","home.xhtml"]
FRUIT="𠮷打开果篮，只留下两只红苹果。"
ACCOUNTS="账册里记着三枚铜钱。"
DOCK="灯船靠岸。"
HOME="船员撑开黄雨伞。"
PREFACE="卷首的独立序言。"

def sample(ncx=False,broken=False,duplicate=False,dock_repeats=1):
    targets=TARGETS.copy()
    if broken:targets[2]="voyage.xhtml#absent"
    def link(i):
        return '<a href="'+targets[i]+'">'+LABELS[i]+'</a>'
    def point(i,children=""):
        return '<navPoint id="n'+str(i)+'"><navLabel><text>'+LABELS[i]+'</text></navLabel><content src="'+targets[i]+'"/>'+children+'</navPoint>'
    nav='nav.ncx' if ncx else 'nav.xhtml'
    nav_mime='application/x-dtbncx+xml' if ncx else 'application/xhtml+xml'
    props='' if ncx else ' properties="nav"'
    title=("旧式航记" if ncx else "港口手记")+("残页" if broken else "重名" if duplicate else "")
    out=BytesIO()
    with ZipFile(out,"w") as z:
        z.writestr("mimetype","application/epub+zip")
        z.writestr("META-INF/container.xml",'<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        z.writestr("OEBPS/book.opf",'<package xmlns="http://www.idpf.org/2007/opf" version="'+('2.0' if ncx else '3.0')+'"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier>harbor</dc:identifier><dc:title>'+title+'</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="toc" href="'+nav+'" media-type="'+nav_mime+'"'+props+'/>'+''.join('<item id="'+i+'" href="'+i+'.xhtml" media-type="application/xhtml+xml"/>' for i in ("voyage","home"))+'</manifest><spine toc="toc"><itemref idref="voyage"/><itemref idref="home"/></spine></package>')
        pubnav=('<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>'+point(0,''.join(point(i) for i in (1,2,3)))+point(4)+'</navMap></ncx>') if ncx else ('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li>'+link(0)+'<ol>'+''.join('<li>'+link(i)+'</li>' for i in (1,2,3))+'</ol></li><li>'+link(4)+'</li></ol></nav></body></html>')
        z.writestr("OEBPS/"+nav,pubnav)
        def html(body):return '<html xmlns="http://www.w3.org/1999/xhtml"><body>'+body+'</body></html>'
        z.writestr("OEBPS/voyage.xhtml",html('<p>'+PREFACE+'</p><h1 id="dock">进港</h1><p>'+DOCK*dock_repeats+'</p><p>'+"沿途观测海面风浪。"*115+'</p><a name="果篮"></a><h2>清点</h2><p>'+FRUIT+'</p><h2 xml:id="accounts">分账</h2><p>'+ACCOUNTS+'</p>'+('<a id="果篮"></a>' if duplicate else '')))
        z.writestr("OEBPS/home.xhtml",html('<h1>返航篇</h1><p>'+HOME+'</p>'))
    return title,out.getvalue()

def exercise(root,args):
    key=secrets.token_urlsafe(24)
    auth=dict(name="馆员",password=secrets.token_urlsafe(18))
    family=dict(name="家人",password=secrets.token_urlsafe(18))
    with instance(root,args.old_image) as (g,box):
        code=docker("exec",box,"reader-rs-server","setup-code").decode().strip()
        admin=Client(g.base,g.call("/auth/setup","POST",dict(auth,code=code))["token"])
        admin.call("/users","POST",family)
        member=Client(g.base,g.call("/auth/login","POST",family)["token"])
        setting="/settings/reading-ai"
        prev=admin.call(setting)
        admin.call(setting,"PUT",dict(enabled=True,allowChapters=True,endpoint="http://127.0.0.1:5129/chat",model="sample",key=key,revision=prev["revision"],memberLimit=40,instanceLimit=200))
        title,content=sample()
        book=admin.call("/books?"+urlencode({"name":title+".epub"}),"POST",content)["id"]
        path="/books/"+book
        pages=[admin.call(path+"/pages/"+str(p))["text"] for p in range(admin.call(path)["pages"])]
        page=next(i for i,s in enumerate(pages) if FRUIT in s)
        off=pages[page].index(FRUIT)
        original=dict(page=page,offset=off,endOffset=off+len(FRUIT),quote=FRUIT,note="旧版记录",tags=["航海"],color="green")
        admin.call(path+"/annotations","POST",original)
        member.call(path+"/progress","PUT",dict(page=page,offset=off,revision=0))
        with model(box,key):
            legacy=admin.call(path+"/chapter-summary?page=0&offset=0&layout=0")
            admin.call(path+"/chapter-summary","POST",dict(page=0,offset=0,layout=0,id=legacy["chapter"]["id"],revision=legacy["service"]["revision"],level=0,index=0))
        for c in (admin,member):c.call(path+"/shelf","PUT",{"on":True},204)
        skew=BytesIO(content)
        with ZipFile(skew,"a") as z:z.comment=b"legacy page layout fixture"
        skewed=admin.call("/books?"+urlencode({"name":"旧分页.epub"}),"POST",skew.getvalue())["id"]
        for c in (admin,member):c.call("/books/"+skewed+"/shelf","PUT",{"on":False},204)
    with closing(sqlite3.connect(root/"data"/"reader.sqlite3")) as db:
        db.execute("UPDATE pages SET body=? WHERE book=? AND number=0",["旧版保留的文字页。",skewed])
        db.commit()
    with instance(root,args.image) as (g,box),model(box,key) as stats:
        admin.base=member.base=g.base
        def preview(path,entries,i,status=200,**edits):
            head=dict(entries[i]["at"] or {"page":0,"offset":0},layout=0,publicationEntry=i)|edits
            return admin.call(path+"/chapter-summary?"+urlencode(head),status=status)
        skew_path="/books/"+skewed
        assert not admin.call(skew_path)["publicationToc"]
        untrusted=admin.call(skew_path+"/edition","POST")["toc"]
        assert untrusted and all(e["at"] is None and e["end"] is None for e in untrusted)
        preview(skew_path,untrusted,1,409)
        assert admin.call(skew_path+"/pages/0")["text"]=="旧版保留的文字页。"
        for old,ncx in ((True,False),(False,True)):
            if old:p=path
            else:
                title,content=sample(ncx=True)
                p="/books/"+admin.call("/books?"+urlencode({"name":title+".epub"}),"POST",content)["id"]
            detail=admin.call(p)
            toc=admin.call(p+"/edition","POST")["toc"]
            assert [e["title"] for e in toc]==LABELS
            assert [e["depth"] for e in toc]==[0,1,1,1,0]
            assert toc[0]["at"]==toc[1]["at"] and toc[2]["at"]["page"]==toc[3]["at"]["page"]
            assert all(e["at"] is not None and e["end"] is not None for e in toc)
            assert [e["title"] for e in detail["publicationToc"]]==["目录前正文",*LABELS[1:]]
            assert len(detail["toc"])==2
            start=detail["publicationToc"][0]
            before=admin.call(p+"/chapter-summary?"+urlencode({"page":0,"offset":0,"layout":0,"publicationEntry":start["publicationEntry"]}))
            assert before["passage"].strip()==PREFACE
            for i,required,excluded in [(0,[DOCK,FRUIT,ACCOUNTS],[PREFACE,HOME]),(1,[DOCK],[PREFACE,FRUIT]),(2,[FRUIT],[DOCK,ACCOUNTS,HOME]),(3,[ACCOUNTS],[FRUIT,HOME]),(4,[HOME],[ACCOUNTS])]:
                d=preview(p,toc,i)
                text="".join(preview(p,toc,i,id=d["chapter"]["id"],part=j)["passage"] for j in range(d["chapter"]["parts"]))
                assert d["chapter"]["title"]==LABELS[i] and all(a in text for a in required) and not any(a in text for a in excluded)
            preview(p,toc,2,409,offset=toc[2]["at"]["offset"]+1)
            if old:
                assert [admin.call(p+"/pages/"+str(i))["text"] for i in range(len(pages))]==pages
                saved=admin.call("/me/annotations")["items"][0]
                assert all(original[k]==saved[k] for k in ("page","offset","endOffset","quote","note"))
                d=preview(p,toc,2)
                resume=member.call(path)
                assert (resume["page"],resume["offset"])==(page,off)
                assert d["saved"] is None and stats()["count"]==0
                payload=dict(toc[2]["at"],layout=0,publicationEntry=2,id=d["chapter"]["id"],revision=d["service"]["revision"],level=0,index=0)
                admin.call(p+"/chapter-summary","POST",payload)
                assert stats()["last"]=={"passage":d["passage"]}
                member.call(p+"/chapter-summary","POST",payload,409)
        plain=admin.call("/books?"+urlencode({"name":"无导航.epub"}),"POST",epub_sample())["id"]
        plain_path="/books/"+plain
        assert not admin.call(plain_path)["publicationToc"]
        simple=admin.call(plain_path+"/chapter-summary?page=0&offset=0&layout=0")
        assert "帆船离开东港" in simple["passage"] and "礁石" not in simple["passage"]
        for duplicate in (False,True):
            title,content=sample(broken=not duplicate,duplicate=duplicate)
            p="/books/"+admin.call("/books?"+urlencode({"name":title+".epub"}),"POST",content)["id"]
            broken=admin.call(p+"/edition","POST")["toc"]
            assert broken[2]["at"] is None and broken[1]["end"] is None
            preview(p,broken,1,409)
            assert ACCOUNTS in preview(p,broken,3)["passage"] and stats()["count"]==1
        # Give the UI a fresh model configuration so a visible send must reach the fixture.
        prev=admin.call(setting);admin.call(setting,"PUT",{k:v for k,v in prev.items() if k!="hasKey"}|{"memberLimit":41})
        if args.browser:
            with browser_session(g.base,root,auth["password"]) as run:
                assert "navigation" in run(Path(__file__).with_name("publication_navigation_browser.cjs"))
            assert stats()["last"]["passage"].strip()=="清点\n"+FRUIT
            print("PASS Edge parent and child previews, note, offline text and publication navigation",flush=True)
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,g.base,family,"android_publication_navigation.cjs")
                assert stats()["last"]["passage"].strip()=="分账\n"+ACCOUNTS
                print("PASS Android applied the publisher entry and sent exactly its text",flush=True)
            finally:adb("shell","am","force-stop","dev.readerrs.app")
    with instance(root,args.image) as (g,_):
        admin.base=g.base
        assert [e["title"] for e in admin.call(path)["publicationToc"]]==["目录前正文",*LABELS[1:]]
    prior=root/"rollback"
    rollback(to_096(root/"data"/"reader.sqlite3",root/"schema59"),prior/"data")
    with instance(prior,args.old_image) as (g,_):
        admin.base=g.base
        assert "publicationToc" not in admin.call(path)
        assert admin.call(path+"/pages/"+str(page))["text"][off:off+len(FRUIT)]==FRUIT
        saved=[n for n in admin.call("/me/annotations")["items"] if n["note"]=="旧版记录"]
        assert saved and saved[0]["offset"]==off
    with instance(prior,args.image) as (g,_):
        admin.base=g.base
        assert not admin.call(path)["publicationToc"]
        assert admin.call(path+"/pages/"+str(page))["text"][off:off+len(FRUIT)]==FRUIT
    shutil.copytree(root/"books",prior/"books",dirs_exist_ok=True)
    with instance(prior,args.image) as (g,_):
        admin.base=g.base
        assert any(e["title"]=="清点" for e in admin.call(path)["publicationToc"])
        assert any(n["quote"]==FRUIT and n["note"]=="旧版记录" for n in admin.call("/me/annotations")["items"])
    print("PASS EPUB 3 and NCX, nested headings, exact model payload, missing/duplicate anchors, recovery of publisher TOC after rollback and re-upgrade",flush=True)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--image",required=True);p.add_argument("--old-image",required=True)
    p.add_argument("--browser",action="store_true");p.add_argument("--adb",default="adb");p.add_argument("--serial");p.add_argument("--apk",type=Path)
    with tempfile.TemporaryDirectory(prefix="family-publication-nav-") as tmp:exercise(Path(tmp),p.parse_args())
