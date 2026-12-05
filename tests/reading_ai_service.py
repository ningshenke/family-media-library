"""Private, deterministic chat endpoint for generated-text acceptance tests."""
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer

lock=threading.Lock()
calls=[]
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def answer(self,status,body):
        data=json.dumps(body,ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        with lock: self.answer(200,{"count":len(calls),"last":calls[-1] if calls else None})

    def do_POST(self):
        if self.headers.get("Authorization")!="Bearer "+os.environ["MODEL_KEY"]:
            return self.answer(401,{"error":"fixture auth"})
        if self.path=="/redirect":
            self.send_response(307)
            self.send_header("Location","/chat")
            self.end_headers()
            return
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert set(body)=={"model","messages","max_tokens","stream"} and not body["stream"]
        system,selected=body["messages"]
        assert (system["role"],selected["role"])==("system","user")
        content=json.loads(selected["content"])
        if "summaries" in content:
            assert set(content)=={"summaries"} and 2<=len(content["summaries"])<=4
        elif "paths" in content:
            assert set(content)=={"paths"} and 1<=len(content["paths"])<=8
        else:
            assert set(content)<={"passage","targetLanguage","question"} and content["passage"]
        with lock: calls.append(content)
        if content.get("question","").startswith("慢问题"): time.sleep(2)
        if self.path=="/limit":return self.answer(429,{})
        if self.path=="/oversize":return self.answer(200,{"padding":"x"*140000})
        if self.path!="/chat":return self.answer(502,{})
        if "paths" in content:
            rows=[{"path":p,"category":"music" if p.endswith(".wav") else "series"} for p in content["paths"]]
            if body["model"]=="slow": time.sleep(2)
            if body["model"]=="retry-once" and sum(c==content for c in calls)==1:
                rows[0]["path"]="unrequested-file.mkv"
            reply=json.dumps(rows,ensure_ascii=False)
        elif "summaries" in content:
            reply="全章概括："+"；".join(content["summaries"])
        elif body["max_tokens"]==420:
            passage=content["passage"]
            if "慢总结" in passage: time.sleep(2)
            reply="概括："+passage[:12]+"…"+passage[-18:]
        else:
            reply="模型回复 · "+content.get("question",content.get("targetLanguage","解释"))+" · "+content["passage"]
        self.answer(200,{"choices":[{"message":{"content":reply}}]})

ThreadingHTTPServer(("127.0.0.1",5129),Handler).serve_forever()
