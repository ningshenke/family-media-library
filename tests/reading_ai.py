"""Exercise consent, exact book anchors, model limits, real inference, client notes and rollback."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
import json
import io
import zipfile
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from music_lists import until
from notebook import Client, instance
from openlist import docker

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_93 import rollback
from rollback_to_0_94 import rollback as to_094
from rollback_to_0_95 import rollback as to_095
from rollback_to_0_96 import rollback as to_096

TEXT="𠮷在岸边停着一条小船。船上有一箱苹果。另有未选中的文字。"
QUOTE="船上有一箱苹果。"

@contextmanager
def model(box,key):
    source=Path(__file__).with_name("reading_ai_service.py").resolve()
    cid=docker("run","-d","--rm","--pull=never","--network","container:"+box,
        "--mount",f"type=bind,source={source},target=/fixture.py,readonly","-e","MODEL_KEY="+key,
        "python:3.12-bookworm","python","/fixture.py").decode().strip()
    def stats():
        return json.loads(docker("exec",cid,"python","-c",
            "import urllib.request as u;print(u.urlopen('http://127.0.0.1:5129/metrics',timeout=3).read().decode())"))
    try:
        until(lambda:docker("exec",cid,"python","-c","import urllib.request as u;print(u.urlopen('http://127.0.0.1:5129/metrics').status)",check=False).strip()==b"200","model fixture")
        yield stats
    finally:
        docker("stop","-t","1",cid)


def exercise(root,args):
    login=dict(name="馆员",password=secrets.token_urlsafe(20))
    family=dict(name="家人",password=secrets.token_urlsafe(20))
    secret=secrets.token_urlsafe(24)
    with instance(root,args.old_image) as (guest,box):
        code=docker("exec",box,"reader-rs-server","setup-code").decode().strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",family)
        member=Client(guest.base,guest.call("/auth/login","POST",family)["token"])
        book=admin.call("/books?"+urlencode({"name":"岸边.txt"}),"POST",TEXT.encode())["id"]
        buf=io.BytesIO()
        with zipfile.ZipFile(buf,"w") as epub:
            epub.writestr("mimetype","application/epub+zip")
            epub.writestr("META-INF/container.xml",'<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
            epub.writestr("book.opf",'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">sample-river</dc:identifier><dc:title>河图</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="c" href="river.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>')
            epub.writestr("river.xhtml",'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>河图</title></head><body><h1>岸边</h1><p>'+QUOTE+'</p></body></html>')
        edition=admin.call("/books?"+urlencode({"name":"河图.epub"}),"POST",buf.getvalue())["id"]
        for client in (admin,member):
            for b in (book,edition):client.call("/books/"+b+"/shelf","PUT",{"on":True},204)
    with instance(root,args.image) as (guest,box), model(box,secret) as stats:
        admin.base=member.base=guest.base
        path="/settings/reading-ai"
        route="/books/"+book+"/assist"
        def setup(**changes):
            prev=admin.call(path)
            data={k:v for k,v in prev.items() if k!="hasKey"}
            return admin.call(path,"PUT",dict(data,**changes))
        def payload(**fields):
            offset=TEXT.index(QUOTE)
            return dict(dict(page=0,offset=offset,endOffset=offset+len(QUOTE),quote=QUOTE,action="explain",revision=member.call("/reading-ai")["revision"]),**fields)
        def send(client=member,status=200,**kw):
            return client.call(route,"POST",payload(**kw),status)
        assert member.call("/reading-ai")["enabled"] is False
        guest.call("/reading-ai",status=401)
        member.call(path,status=403)
        send(status=403)
        endpoint="http://127.0.0.1:5129/chat"
        initial=setup(endpoint=endpoint,model="sample",enabled=True,key=secret)
        assert initial["hasKey"] and secret not in str(initial)+str(member.call("/reading-ai"))
        assert "endpoint" not in member.call("/reading-ai")
        old=payload()
        admin.call(path,"PUT",{k:v for k,v in initial.items() if k!="hasKey"} | {"revision":1},409)
        member.call("/books/"+"0"*64+"/assist","POST",old,404)
        send(status=409,quote="海"+QUOTE[1:])
        send(status=400,endOffset=700000)
        send(status=400,action="ask",question="")
        assert stats()["count"]==0
        assert send()["cached"] is False and send()["cached"] is True
        assert send(admin)["cached"] is False and stats()["count"]==2
        send(action="translate",language="English")
        assert stats()["last"]=={"passage":QUOTE,"targetLanguage":"English"}
        assert send(action="ask",question="船上有什么？")["answer"].endswith(QUOTE)
        assert stats()["last"]=={"passage":QUOTE,"question":"船上有什么？"}
        count=stats()["count"]
        with ThreadPoolExecutor() as pool:
            first=pool.submit(send,action="ask",question="慢问题一")
            until(lambda:stats()["count"]>count,"in-flight model request")
            send(status=429,action="ask",question="慢问题一")
            assert not first.result()["cached"]
        assert stats()["count"]==count+1
        count=stats()["count"]
        with ThreadPoolExecutor() as pool:
            first=pool.submit(send,status=403,action="ask",question="慢问题二")
            until(lambda:stats()["count"]>count,"pending model response")
            setup(enabled=False)
            first.result()
        setup(enabled=True)
        member.call(route,"POST",old,409)
        temporary=Client(guest.base,guest.call("/auth/login","POST",family)["token"])
        count=stats()["count"]
        with ThreadPoolExecutor() as pool:
            first=pool.submit(send,temporary,401,action="ask",question="慢问题退出")
            until(lambda:stats()["count"]>count,"model request before logout")
            temporary.call("/auth/logout","POST",status=204)
            first.result()
        assert not send(action="ask",question="慢问题退出")["cached"]
        setup(memberLimit=1)
        send(status=429,action="ask",question="配额")
        setup(memberLimit=80,instanceLimit=1)
        send(status=429,action="ask",question="实例配额")
        for suffix,status in [("redirect",502),("limit",429),("oversize",502)]:
            setup(endpoint=endpoint.replace("chat",suffix),key=secret,instanceLimit=100)
            send(status=status)
        config=setup(endpoint=endpoint)
        assert not config["hasKey"]
        send(status=502)
        setup(key=secret)
        print("PASS default-off, exact authorized selection, secret rotation, per-account cache, concurrent duplicate, revocation, quotas and bounded upstream errors",flush=True)
        if args.model_endpoint:
            setup(endpoint=args.model_endpoint,key="",model=args.model_name)
            answer=send(action="ask",question="原文提到哪种水果？只回答水果名。")["answer"]
            assert "苹果" in answer,answer
            print("PASS actual private model inference on generated text; answer identifies the selected fruit",flush=True)
        setup(endpoint=endpoint,key=secret,model="sample")
        if args.browser:
            pos=TEXT.index(QUOTE)
            admin.call("/books/"+book+"/annotations","POST",dict(page=0,offset=pos,endOffset=pos+len(QUOTE),quote=QUOTE,color="green",note="原有笔记",tags=["舟"]))
            with browser_session(guest.base,root,login["password"]) as check:
                assert "anchored" in check(Path(__file__).with_name("reading_ai_browser.cjs"))
            n=admin.call("/me/annotations")["items"][0]
            assert n["quote"]==QUOTE and "English" in n["note"]
            assert not member.call("/me/annotations")["items"]
            print("PASS Edge preview and explicit consent, superseded answer, cached selection, retained original note, EPUB publication text selection",flush=True)
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,family,"android_reading_ai.cjs")
                assert "手机上有什么" in member.call("/me/annotations")["items"][0]["note"]
                print("PASS installed Android app: member asked about the selected text and saved an anchored note",flush=True)
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
    with instance(root,args.image) as (guest,_):
        admin.base=guest.base
        assert admin.call(path)["enabled"]
        assert admin.call("/reading-ai")["model"]=="sample"
        if args.browser:assert admin.call("/me/annotations")["items"][0]["quote"]==QUOTE
    prior=root/"rollback"
    source=root/"data"/"reader.sqlite3"
    with closing(sqlite3.connect(source.as_uri()+"?mode=ro",uri=True)) as db:
        schema=db.execute("PRAGMA user_version").fetchone()[0]
    if schema in (60,61):
        source=to_096(source,root/"schema59"); schema=59
    if schema==59: source=to_095(source,root/"schema58")
    if schema in (58,59): source=to_094(source,root/"intermediate")
    rollback(source,prior/"data")
    copy = prior/"data"/"reader.sqlite3"
    assert secret.encode() not in copy.read_bytes()
    with instance(prior,args.old_image) as (guest,_):
        admin.base=guest.base
        admin.call(path,status=404)
        if args.browser:assert admin.call("/me/annotations")["items"][0]["quote"]==QUOTE
    with instance(prior,args.image) as (guest,_):
        admin.base=guest.base
        assert not admin.call(path)["enabled"]
    print("PASS restart and independent rollback copy retains ordinary notes; re-upgrade starts with AI disabled",flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--image",required=True);p.add_argument("--old-image",required=True)
    p.add_argument("--browser",action="store_true");p.add_argument("--adb",default="adb")
    p.add_argument("--serial");p.add_argument("--apk",type=Path)
    p.add_argument("--model-endpoint");p.add_argument("--model-name",default="family-test")
    with tempfile.TemporaryDirectory(prefix="family-reading-assist-") as directory:
        exercise(Path(directory),p.parse_args())
