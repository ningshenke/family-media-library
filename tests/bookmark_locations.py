"""Relocate archived bookmarks on either a packaged Windows host or a disposable Linux image."""
import argparse
from contextlib import closing, contextmanager
import json
from pathlib import Path
import secrets
import sqlite3
import subprocess
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client, instance
from notebook_restore import RESTORE, apply, choice, preview
from windows_comic_upgrade import windows_host


@contextmanager
def serve(root, args, setup=False):
    if args.host:
        with windows_host(root, args.host, setup=setup) as host:
            yield host
    else:
        with instance(root, args.image) as (guest, container):
            code = subprocess.check_output(["docker","exec",container,"reader-rs-server","setup-code"],
                                           text=True).strip() if setup else None
            yield guest, code


def archive(record):
    return dict(format="reader-rs.annotations", version=1, offsetUnit="unicode-scalar",
                endExclusive=True, items=[], bookmarks=[record])


def exercise(root, args):
    room = root / "room"
    room.mkdir()
    login = dict(name="馆员", password=secrets.token_hex(18))
    other = dict(name="成员", password=secrets.token_hex(18))
    phrase = "青山𠮷渡"
    repeated = "".join("岸%02d，"%i + phrase + "。水面如镜。" for i in range(31))
    with serve(room, args, True) as (guest, code):
        admin = Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",other)
        def upload(title, text):
            return admin.call("/books?"+urlencode(dict(name=title+".txt")),"POST",text.encode())["id"]
        book = upload("渡口记", repeated)
        long = upload("连页", "旧渡口的灯火。"*2300)
        private = upload("私藏", "沙洲暮色。")
    # Keep the same content ID in this synthetic parser upgrade. Split the
    # phrase across the first two pages, then revise only the continuation.
    db_file = room/"data"/"reader.sqlite3"
    def continuation(body):
        with closing(sqlite3.connect(db_file)) as db, db:
            assert db.execute("UPDATE pages SET heading=NULL,body=? WHERE book=? AND number=1",(body,long)).rowcount==1
    with closing(sqlite3.connect(db_file)) as db, db:
        db.execute("UPDATE pages SET body='傍晚🌙，A ' WHERE book=? AND number=0",[long])
        source, = db.execute("SELECT path FROM locations WHERE book=?",[private]).fetchone()
        rel = ".reader-acquired/"+private+".txt"
        (room/"books"/rel).parent.mkdir(exist_ok=True)
        (room/"books"/source).rename(room/"books"/rel)
        db.execute("UPDATE locations SET path=? WHERE book=?",[rel,private])
        db.execute("INSERT INTO opds_owners SELECT ?,id FROM users WHERE name=?",[private,login["name"]])
    continuation("𠮷渡，晴。")
    locate = RESTORE+"locate-bookmark"
    def connect(guest, creds):
        return Client(guest.base,guest.call("/auth/login","POST",creds)["token"])
    with serve(room,args) as (guest,_):
        admin = connect(guest,login)
        member = connect(guest,other)
        q = dict(book=long, query="A 𠮷渡")
        guest.call(locate,"POST",q,401)
        member.call(locate,"POST",dict(book=private,query="暮色"),404)
        for invalid in ["", "  ", "a"*81]:
            admin.call(locate,"POST",dict(q,query=invalid),400)
        for miss in ["a 𠮷渡", "A𠮷渡"]:
            assert not admin.call(locate,"POST",dict(q,query=miss))["items"]
        hit, = admin.call(locate,"POST",q)["items"]
        assert (hit["page"],hit["offset"],hit["quote"])==(0,4,"A ")
        data = archive(hit)
        rows = preview(admin,data)
        assert rows[0]["status"]=="new"
        before = choice(rows,0)
        assert not admin.call("/me/bookmarks")["items"]
    for text in ["𠮷渡，雨。", "另一个渡口。"]:
        continuation(text)
        with serve(room,args) as (guest,_):
            admin = connect(guest,login)
            assert preview(admin,data)[0]["status"]=="changed"
            apply(admin,data,[before],409)
            assert not admin.call("/me/bookmarks")["items"]
    continuation("𠮷渡，晴。")
    with serve(room,args) as (guest,_):
        admin = connect(guest,login)
        assert apply(admin,data,[before])["saved"]==1
        assert preview(admin,data)[0]["status"]=="same"
        assert not connect(guest,other).call("/me/bookmarks")["items"]
        print("PASS exact cross-page text, changed context, stale approval and access checks",flush=True)
        incoming = archive(dict(book=book,page=0,offset=0,quote="旧版文字",createdAt=12345))
        (root/"bookmarks.json").write_text(json.dumps(incoming,ensure_ascii=False),encoding="utf-8")
        with browser_session(guest.base,root,login["password"]) as run:
            result = run(Path(__file__).with_name("bookmark_locations_browser.cjs"))
            assert "relocationOK" in result.split("### Ran Playwright code")[0]
    with serve(room,args) as (guest,_):
        admin = connect(guest,login)
        saved, = admin.call("/me/bookmarks?book="+book)["items"]
        assert saved["offset"]==repeated.rindex(phrase) and saved["quote"]==repeated[saved["offset"]:][:40]
        assert saved["createdAt"]==12345
        assert admin.call("/books/"+book)["revision"]==0
        print("PASS browser choice 31, canceled choice, explicit apply, restart, preserved date and progress")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    target=parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host",type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp),parser.parse_args())
