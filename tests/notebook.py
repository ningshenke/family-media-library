"""Exercise the public image using only generated books and disposable local accounts."""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener

HTTP = build_opener(ProxyHandler({}))

class Client:
    def __init__(self, base, token=None):
        self.base, self.token = base, token

    def call(self, path, method="GET", body=None, status=200, *, timeout=15):
        headers = {"Authorization": "Bearer "+self.token} if self.token else {}
        if body is not None and not isinstance(body, bytes):
            body = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        req = Request(self.base+"/api/v1"+path, body, headers, method=method)
        try:
            result = HTTP.open(req, timeout=timeout)
        except HTTPError as error:
            result = error
        with result:
            assert result.status == status, (path, result.status, status)
            raw = result.read()
            return json.loads(raw) if raw.startswith((b"{", b"[")) else None

@contextmanager
def instance(directory, image, *, audio=False, videos=False, video_cache_mib=None):
    mounts = [] if video_cache_mib is None else ["-e", f"VIDEO_CACHE_MIB={video_cache_mib}"]
    for name in ("books", "data"):
        mount = directory/name
        mount.mkdir(exist_ok=True)
        mount.chmod(0o777)
        mounts.extend(["--mount", f"type=bind,source={mount.resolve()},target=/{name}"])
    if audio:
        for name, setting in (("music","MUSIC_DIR"),("audiobooks","AUDIOBOOKS_DIR")):
            source=directory/name
            inbox=source/".family-inbox"
            inbox.mkdir(parents=True,exist_ok=True)
            inbox.chmod(0o777)
            mounts.extend(["-e",setting+"=/"+name,
                "--mount",f"type=bind,source={source.resolve()},target=/{name},readonly",
                "--mount",f"type=bind,source={inbox.resolve()},target=/{name}/.family-inbox"])
    if videos:
        originals=directory/"videos"
        originals.mkdir(exist_ok=True)
        originals.chmod(0o777)
        mounts.extend(["--mount",f"type=bind,source={originals.resolve()},target=/videos"])
    else:
        mounts.extend(["--tmpfs","/videos:uid=10001,gid=10001"])
    tag = subprocess.check_output(["docker","run","-d","--pull=never","--network","bridge","-p","127.0.0.1::5890",
        "-e","DATA_DIR=/data","-e","BOOKS_DIR=/books","-e","VIDEOS_DIR=/videos",
        *mounts,image],text=True).strip()
    try:
        addr = subprocess.check_output(["docker","port",tag,"5890/tcp"],text=True).strip()
        guest = Client("http://"+addr)
        for _ in range(100):
            try:
                guest.call("/health")
                break
            except (URLError,ConnectionError):
                time.sleep(.15)
        else:
            raise RuntimeError("Fixture server did not start")
        yield guest, tag
    finally:
        subprocess.run(["docker","rm","-f",tag],check=True,stdout=subprocess.DEVNULL)

def exercise(directory, image, old_image, client_check=None):
    owner = {"name":"馆员","password":secrets.token_urlsafe(24)}
    member = {"name":"读者","password":secrets.token_urlsafe(24)}
    with instance(directory,old_image or image) as (guest,container):
        code = subprocess.check_output(["docker","exec",container,"reader-rs-server","setup-code"],text=True).strip()
        key = guest.call("/auth/setup","POST",dict(owner,code=code))["token"]
        admin = Client(guest.base,key)
        admin.call("/users","POST",member)
        other = guest.call("/auth/login","POST",member)["token"]
        book = admin.call("/books?"+urlencode({"name":"渡口.txt"}),"POST","晨𠮷初渡，舟行不息。".encode())["id"]
        solo = admin.call("/books?"+urlencode({"name":"山川.txt"}),"POST","山水之间。".encode())
        target = "/books/"+book
        admin.call(target+"/bookmarks","POST",{"page":0,"offset":3})
        admin.call(target+"/annotations","POST",{"page":0,"offset":1,"endOffset":3,"quote":"𠮷初","color":"amber","note":"初读","tags":["渡","山川"]})
        admin.call(target+"/shelf","PUT",{"on":True},204)
    with instance(directory,image) as (guest,_):
        admin,reader = Client(guest.base,key),Client(guest.base,other)
        review = target+"/review"
        assert admin.call(review)["revision"] == 0
        def save(client,route,body,revision,status=200):
            return client.call(route,"PUT",dict(body=body,revision=revision),status)
        first = save(admin,review,"舟上的书评",0)
        assert save(admin,review,"舟上的书评",0) == first
        save(admin,review,"旧草稿",0,409)
        assert reader.call(review)["body"] == ""
        save(reader,review,"另一位读者的书评",0)
        only = "/books/"+solo["id"]+"/review"
        save(admin,only,"只有书评",0)
        assert len(admin.call("/me/notebook/export")["books"]) == 2
        scoped = admin.call("/me/notebook/export?"+urlencode({"tag":"渡"}))
        assert len(scoped["books"])==1 and scoped["books"][0]["review"]["body"]=="舟上的书评"
        note, = scoped["items"]
        assert (note["offset"],note["endOffset"],note["quote"])==(1,3,"𠮷初") and not scoped["bookmarks"]
        assert not admin.call("/me/notebook/export?"+urlencode({"tag":"山"}))["books"]
        marked = admin.call("/me/notebook/export?kind=bookmark")
        mark, = marked["bookmarks"]
        assert mark["book"]==book and mark["page"]==0 and mark["offset"]==3 and not marked["items"]
        assert not reader.call("/me/notebook")["items"]
        guest.call(review,status=401)
        guest.call("/me/notebook/export",status=401)
        admin.call("/books/unknown/review",status=404)
        for route in ["/sources","/video-sources","/programs"]:
            admin.call(route,status=404)
        path = directory/"books"/solo["path"]
        path.rename(path.with_suffix(".absent"))
        admin.call("/books/scan","POST")
        assert admin.call(only)["body"]=="只有书评"
        reader.call(only,status=404)
        assert all(b["id"]!=solo["id"] for b in reader.call("/me/notebook/books"))
        if client_check:
            client_check(guest,owner,book)
    with instance(directory,image) as (guest,_):
        admin = Client(guest.base,key)
        value = admin.call(target+"/review")
        assert value["body"]
        clean = save(admin,target+"/review","",value["revision"])
        assert not clean["body"] and clean["revision"]>value["revision"]
        save(admin,target+"/review","过期的旧正文",value["revision"],409)
    print("PASS migrated records, filters, Unicode positions, account isolation, missing original, conflicts and restart")

if __name__ == "__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--image", default="family-media-library:0.66.0")
    p.add_argument("--old-image")
    p.add_argument("--browser", action="store_true")
    p.add_argument("--serial", help="Dedicated Android emulator for the mobile UI check")
    p.add_argument("--apk", type=Path)
    p.add_argument("--adb", default="adb")
    args=p.parse_args()
    if args.serial and (not args.apk or not args.browser):
        p.error("The cross-device check requires --browser and --apk")
    def clients(guest, owner, book):
        from browser_session import browser_session
        with browser_session(guest.base, Path(tmp), owner["password"]) as run:
            assert '"downloaded":true' in run(Path(__file__).with_name("notebook_browser.cjs"))
        exported=json.loads((Path(tmp)/"notebook.json").read_text(encoding="utf8"))
        mark, = exported["bookmarks"]
        assert mark["book"]==book and mark["offset"]==3 and exported["items"]==[]
        md=(Path(tmp)/"notebook.md").read_text(encoding="utf8")
        assert "在网页写下的书评" in md and "> 𠮷初" in md and "只有书评" not in md
        if args.serial:
            from android_session import install_emulator_apk,run_webview
            adb=install_emulator_apk(args)
            run_webview(args,adb,guest.base,owner)
            token=guest.call("/auth/login","POST",owner)["token"]
            assert Client(guest.base,token).call("/books/"+book+"/review")["body"]=="手机续写书评"
            print("PASS mobile revision read on a fresh desktop session and copied on Android")
        print("PASS Edge bookmark return, filtered Markdown and JSON downloads")
    with tempfile.TemporaryDirectory(prefix="family-notebook-") as tmp:
        exercise(Path(tmp),args.image,args.old_image,clients if args.browser else None)
