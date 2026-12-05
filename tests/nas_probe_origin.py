"""Loopback-only OpenList protocol fixture for measuring bytes read from generated films."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import threading

FILES = {
    "head.mp4":"head.mp4", "tail.mov":"tail.mov", "family.mkv":"family.mkv",
    "fallback.mp4":"small.mp4", "oversize.mp4":"head.mp4", "wrong.mov":"tail.mov",
    "changed.mov":"tail.mov", "short.mov":"tail.mov", "revoked.mov":"tail.mov",
    "plain.mp4":"plain.mp4", "dense.mov":"dense.mov",
    "cancel.mov":"tail.mov", "after.mp4":"head.mp4",
}
ROOT=Path("/samples")
reads=[]
lock=threading.Lock()
release=threading.Event()
cancel_release=threading.Event()


class Origin(BaseHTTPRequestHandler):
    def log_message(self,*_): pass

    def reply(self,status,body):
        data=json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def entry(self,name):
        return dict(name=name,is_dir=False,modified="2030-01-01",size=(ROOT/FILES[name]).stat().st_size)

    def do_POST(self):
        if self.headers.get("Authorization")!=os.environ["TEST_TOKEN"]: return self.reply(403,{})
        request=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path=="/api/fs/list" and request["path"]=="/":
            data=dict(total=len(FILES),content=[self.entry(name) for name in FILES])
        elif self.path=="/api/fs/get" and request["path"][1:] in FILES:
            name=request["path"][1:]
            data=dict(self.entry(name),raw_url="http://127.0.0.1:5103/files/"+name)
        else:return self.reply(404,{})
        self.reply(200,dict(code=200,data=data))

    def do_GET(self):
        if self.path=="/stats":
            with lock:self.reply(200,reads)
            return
        if self.path=="/release-cancel":
            cancel_release.set();return self.reply(200,{})
        if self.path=="/release":
            release.set();return self.reply(200,{})
        name=self.path.removeprefix("/files/")
        if name not in FILES:return self.reply(404,{})
        if self.headers.get("Authorization") or self.headers.get("Cookie"):return self.reply(403,{})
        path=ROOT/FILES[name]
        size=path.stat().st_size
        requested=self.headers.get("Range")
        partial=requested and name not in ("fallback.mp4","oversize.mp4")
        start,end=0,size-1
        if partial:
            match=re.fullmatch(r"bytes=(\d+)-(\d+)",requested)
            if not match:return self.reply(416,{})
            start,end=map(int,match.groups())
            if not 0<=start<=end<size:return self.reply(416,{})
        with lock:
            previous=any(row["name"]==name for row in reads)
            record=dict(name=name,requested=requested,first=start,last=end,written=0)
            reads.append(record)
        if name=="revoked.mov":release.wait(20)
        if name=="cancel.mov":cancel_release.wait(20)
        self.send_response(206 if partial else 200)
        if partial:
            self.send_header("Content-Range",f"bytes {start+(name=='wrong.mov')}-{end}/{size}")
        self.send_header("ETag",'"second"' if previous and name=="changed.mov" else '"first"')
        length=end-start+1
        self.send_header("Content-Length",str(length))
        self.end_headers()
        try:
            with path.open("rb") as f:
                f.seek(start)
                remaining=length-1 if name=="short.mov" else length
                while remaining:
                    data=f.read(min(65536,remaining))
                    if not data:break
                    self.wfile.write(data)
                    with lock:record["written"]+=len(data)
                    remaining-=len(data)
        except (BrokenPipeError,ConnectionResetError):
            pass


if __name__=="__main__":
    ThreadingHTTPServer(("127.0.0.1",5103),Origin).serve_forever()
