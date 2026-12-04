"""A loopback-only secondary download origin with valid and invalid Range responses."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import threading
from urllib.parse import urlsplit


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, data=b"", headers=()):
        self.send_response(status)
        for key, value in headers:
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.server.server_port != 5101 or self.headers.get("Authorization") != os.environ["TEST_TOKEN"]:
            return self.reply(403)
        data=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if data["password"] != os.environ["TEST_PASSWORD"]:
            return self.reply(403)
        items=[{"name":name,"modified":"2030-01-01","size":24,"is_dir":False}
               for name in ("valid.mp4","invalid.mp4")]
        if self.path=="/storage/api/fs/list" and data["path"]=="/":
            result={"total":len(items),"content":items}
        elif self.path=="/storage/api/fs/get":
            item=next(x for x in items if "/"+x["name"]==data["path"])
            result=dict(item,raw_url="http://127.0.0.1:5101/download/"+item["name"])
        else:
            return self.reply(404)
        self.reply(200,json.dumps({"code":200,"data":result}).encode())

    def do_GET(self):
        if self.path=="/ready":
            return self.reply(200)
        name=urlsplit(self.path).path.rsplit("/",1)[-1]
        if name not in {"valid.mp4","invalid.mp4"}:
            return self.reply(404)
        if self.headers.get("Authorization") or self.headers.get("Cookie"):
            return self.reply(403)  # Downloads on both origins must omit credentials.
        if self.server.server_port==5101:
            return self.reply(307,headers=[("Location","http://127.0.0.1:5102/media/"+name)])
        body=b"synthetic transfer bytes"
        if name=="invalid.mp4":
            return self.reply(200,body)  # The driver ignored the Range request.
        if self.headers.get("Range")=="bytes=4-15":
            return self.reply(206,body[4:16],[("Content-Range",f"bytes 4-15/{len(body)}")])
        self.reply(200,body)


secondary=ThreadingHTTPServer(("127.0.0.1",5102),Handler)
threading.Thread(target=secondary.serve_forever,daemon=True).start()
ThreadingHTTPServer(("127.0.0.1",5101),Handler).serve_forever()
