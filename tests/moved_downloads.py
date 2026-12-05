"""Recover interrupted media downloads with the original HTTP origin permanently offline."""
import argparse
from contextlib import contextmanager
from copy import copy
import hashlib
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
from threading import Thread
from urllib.parse import urlsplit

from address_recovery import launcher, origin, screen
from android_session import enter_room, install_emulator_apk, run_webview, tap_control
from audio_uploads import sample
from moved_annotations import tap_prefix
from notebook import Client, instance
from openlist import docker, FOLDER, NAME, storage
from originals import scan_video
from video_versions import video


class Traffic:
    def __init__(self, cutoff=None):
        self.cutoff = cutoff
        self.changed = False
        self.ranges = []
        self.calls = 0


@contextmanager
def endpoint(upstream, traffic, port=0):
    # Loopback fixture only. Keep credentials and signed media URLs out of captured results.
    class Forward(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            traffic.calls += 1
            if upstream is None:
                self.send_error(503)
                return
            media = ("/api/v1/play/video/" in self.path or "/api/v1/offline/media/audio/" in self.path
                     and not self.path.endswith("/guide") or self.path.endswith("/download"))
            offset = re.fullmatch(r"bytes=(\d+)-(\d+)", self.headers.get("Range",""))
            if media and self.command=="GET" and offset:
                first = int(offset.group(1))
                traffic.ranges.append(first)
                if traffic.cutoff is not None and first>=traffic.cutoff:
                    self.send_error(503)
                    return
            server = HTTPConnection("127.0.0.1",urlsplit(upstream).port,timeout=45)
            try:
                headers = {k:v for k,v in self.headers.items() if k.lower() not in ("host","connection","proxy-connection")}
                body = self.rfile.read(int(self.headers.get("Content-Length",0)))
                if hasattr(traffic,"interrupt") and traffic.interrupt(self.command,self.path,headers,body):
                    self.send_error(503)
                    return
                server.request(self.command,self.path,body=body,headers=headers)
                reply = server.getresponse()
                self.send_response(reply.status)
                for k,v in reply.getheaders():
                    if k.lower() not in ("transfer-encoding","connection","date","server"):
                        if media and traffic.changed and k.lower()=="etag": v='"changed-rendition"'
                        self.send_header(k,v)
                self.end_headers()
                if self.command!="HEAD":
                    if hasattr(traffic,"page_batch") and self.path.endswith("/offline/pages") and reply.status==200:
                        payload=reply.read()
                        traffic.page_batch(body,payload)
                        self.wfile.write(payload)
                    else:
                        shutil.copyfileobj(reply,self.wfile)
            except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):
                pass
            finally:
                server.close()
        do_POST = do_PUT = do_HEAD = do_DELETE = do_GET

    with ThreadingHTTPServer(("127.0.0.1",port),Forward) as http:
        worker=Thread(target=http.serve_forever,daemon=True)
        worker.start()
        try:
            yield "http://127.0.0.1:"+str(http.server_port)
        finally:
            http.shutdown()
            worker.join()


def exercise(root,args):
    previous = copy(args)
    previous.apk = args.old_apk
    adb = install_emulator_apk(previous)
    admin = dict(name="馆员",password=secrets.token_urlsafe(20))
    member = dict(name="家人",password=secrets.token_urlsafe(20))
    source = root/"source"
    for kind,folder in [("videos","影片"),("music","曲集"),("audiobooks","旅途")]:
        (source/kind/folder).mkdir(parents=True)
    clip = source/"videos"/"影片"/"星港.mp4"
    video(args.ffmpeg,clip,15)
    # An ISO BMFF free-space box makes several real byte ranges without a slow encode.
    with clip.open("ab") as stream:
        pad = bytes(range(256))*20480
        stream.write((len(pad)+8).to_bytes(4,"big")+b"free"+pad)
    song,chapter,nas_audio = sample(62,44100),sample(63,44100),sample(64,44100)
    (source/"music"/"曲集"/"海风.wav").write_bytes(song)
    (source/"audiobooks"/"旅途"/"渡口.wav").write_bytes(chapter)
    hashes = {k:hashlib.sha256(v).hexdigest() for k,v in
              [("星港",clip.read_bytes()),("海风",song),("渡口",chapter),(NAME,nas_audio)]}

    def view(base,mode,title="",login=None,enter=False,script="android_moved_downloads.cjs"):
        return run_webview(args,adb,base,member if login is None else login,script,enter,(mode,title))

    def select(base):
        launcher(adb)
        tap_control(adb,"text","换址后找回旧下载")
        tap_control(adb,"text","选择旧地址")
        tap_control(adb,"text",origin(base))
        tap_control(adb,"text","接续未完成的影音下载")

    def take(title):
        tap_prefix(adb,title+" · 已下载")
        tap_control(adb,"text","接到新地址")

    with storage(None,nas_audio,clip.read_bytes()) as (nas,token,_):
        with instance(source,args.image,videos=True,audio=True) as (guest,box), endpoint(guest.base,Traffic(2097152)) as old:
            code=docker("exec",box,"reader-rs-server","setup-code").decode().strip()
            manager=Client(guest.base,guest.call("/auth/setup","POST",dict(admin,code=code))["token"])
            manager.call("/users","POST",member)
            scan_video(manager)
            for kind in ["music","audiobooks"]: manager.call("/"+kind+"/scan","POST")
            config = dict(name="家庭目录",base=nas,root=FOLDER,enabled=True,direct=True)
            lib = "/nas/"+manager.call("/nas","POST",dict(config,token=token))["id"]
            manager.call(lib+"/scan","POST")
            manager.call(lib,"PUT",dict(config,revision=1,members=[member["name"]]))
            view(old,"partial",enter=True)
        print("PASS four old-APK downloads interrupted after their first 2 MiB, old server stopped",flush=True)
        adb = install_emulator_apk(args)
        dest = root/"destination"
        shutil.copytree(source,dest)
        old_access, live = Traffic(),Traffic(4194304)
        with endpoint(None,old_access,urlsplit(old).port), instance(dest,args.image,videos=True,audio=True) as (guest,_), endpoint(guest.base,live) as new:
            view(new,"login",login=admin,enter=True,script="android_address_recovery.cjs")
            select(old)
            screen(adb,"书房或账号与旧下载不一致")
            enter_room(adb,origin(new))
            view(new,"logout",login=admin,script="android_address_recovery.cjs")
            view(new,"login",script="android_address_recovery.cjs")
            manager=Client(guest.base,guest.call("/auth/login","POST",admin)["token"])
            select(old)
            live.changed=True
            take("星港")
            screen(adb,"影音文件或播放版本已变化")
            assert not live.ranges
            live.changed=False
            select(old)
            take("星港")
            view(new,"waiting","星港")
            assert live.ranges==[2097152,4194304], live.ranges
            live.cutoff=None
            select(old)
            take("星港")
            view(new,"done","星港")
            assert live.ranges==[2097152,4194304,4194304], live.ranges
            print("PASS account isolation, same-size changed validator refused, suffix resumed twice with no prefix requests",flush=True)
            for title in ["海风","渡口",NAME]:
                before=len(live.ranges)
                select(old)
                if title==NAME:
                    manager.call(lib,"PUT",dict(config,revision=2,members=[]))
                    take(title)
                    screen(adb,"请核对原件及账号权限")
                    assert len(live.ranges)==before
                    manager.call(lib,"PUT",dict(config,revision=3,members=[member["name"]]))
                    select(old)
                take(title)
                view(new,"done",title)
                assert live.ranges[before:]==[2097152,4194304], live.ranges[before:]
            before=len(live.ranges)
            select(old)
            take("星港")
            view(new,"done","星港")
            assert len(live.ranges)==before
            assert old_access.calls==0, old_access.calls
        enter_room(adb,origin(new),offline=True)
        view(new,"verify",login=dict(member,hashes=hashes))
        launcher(adb)
        tap_control(adb,"text","换址后找回旧下载")
        tap_control(adb,"text","选择旧地址")
        tap_control(adb,"text",origin(old))
        view(old,"storage",script="android_moved_transfer_storage.cjs")
        print("PASS cached bytes of all four originals match; cold offline video decoded and sought; NAS grant enforced, repeated selection made no duplicate transfer, zero requests to reassigned old origin",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-apk",type=Path,required=True)
    parser.add_argument("--apk",type=Path,required=True)
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--serial",required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    with tempfile.TemporaryDirectory(prefix="family-transfer-") as folder:
        exercise(Path(folder),parser.parse_args())
