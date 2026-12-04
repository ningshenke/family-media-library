"""Exercise a real household NAS through a private OpenList Local driver and the Reader API."""
import argparse
from contextlib import closing, contextmanager
import io
from ipaddress import IPv4Address
import json
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from http.client import HTTPConnection
from urllib.parse import urlsplit
from urllib.request import Request
import wave

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, HTTP, instance

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_87 import rollback

OPENLIST = "openlistteam/openlist@sha256:a014c4d7c9ea4960a57eb22d0541c1753d141016846e8e0f67f3547d573d4547"
FOLDER = "/家庭影音"
NAME = "江畔朗读.wav"


def docker(*args, data=None, check=True):
    result = subprocess.run(["docker", *args], input=data, capture_output=True, timeout=45)
    if check and result.returncode:
        raise RuntimeError("Fixture container command failed, code %d" % result.returncode)
    return result.stdout


def wav():
    stream = io.BytesIO()
    with wave.open(stream, "wb") as audio:
        audio.setparams((1, 2, 8000, 0, "NONE", "PCM"))
        audio.writeframes(b"\0\0" * 8000 * 12)
    return stream.getvalue()


@contextmanager
def storage(network, sample, video):
    password = secrets.token_urlsafe(24)
    mode = "container:"+network if network else "bridge"
    box = docker("run","--rm","-d","--pull=never","--network",mode,
                 "--tmpfs","/opt/openlist/data:rw,uid=1001,gid=1001,mode=700",
                 "-e","OPENLIST_ADMIN_PASSWORD="+password,OPENLIST).decode().strip()
    base = "http://127.0.0.1:5244"
    try:
        def post(path, body, token=None):
            headers = ["--header=Authorization: "+token] if token else []
            reply = docker("exec",box,"wget","-qO-","--header=Content-Type: application/json",
                           *headers,"--post-data="+json.dumps(body),base+path)
            envelope = json.loads(reply)
            assert envelope["code"] == 200, (path, envelope["code"])
            return envelope["data"]
        for _ in range(60):
            if docker("exec",box,"wget","-qO-",base+"/api/public/settings",check=False):
                break
            time.sleep(.25)
        token = post("/api/auth/login", {"username":"admin","password":password})["token"]
        docker("exec",box,"mkdir","-p","/tmp/media/专辑")
        docker("exec","-i",box,"tee","/tmp/media/专辑/"+NAME,data=sample)
        docker("exec","-i",box,"tee","/tmp/media/家庭短片.mp4",data=video)
        docker("exec","-i",box,"tee","/tmp/media/专辑/资料.txt",data=b"unindexed")
        # Force a second directory page, without placing dummy files in the host library.
        docker("exec",box,"sh","-c",'i=1; while [ "$i" -le 201 ]; do echo x > "/tmp/media/$i.flac"; i=$((i+1)); done')
        post("/api/admin/storage/create", {"mount_path":FOLDER,"driver":"Local",
             "addition":json.dumps({"root_folder_path":"/tmp/media","thumbnail":False})},token)
        reachable=base
        if not network:
            ip=IPv4Address(docker("inspect","--format","{{.NetworkSettings.Networks.bridge.IPAddress}}",box).decode().strip())
            reachable=f"http://{ip}:5244"
        yield reachable,token,box
    finally:
        docker("stop","-t","2",box)


def get_slice(url, expected, sample=None):
    try:
        response=HTTP.open(Request(url,headers={"Range":"bytes=4-15"}),timeout=12)
    except HTTPError as error:
        response=error
    with response:
        assert response.status==expected,(response.status,expected)
        if expected==206:
            assert response.headers["Content-Range"]==f"bytes 4-15/{len(sample)}"
            assert response.read()==sample[4:16]


def check_download_boundaries(admin, network):
    token,password=secrets.token_urlsafe(20),secrets.token_urlsafe(16)
    fixture=Path(__file__).with_name("openlist_download_fixture.py").resolve()
    box=docker("run","--rm","-d","--pull=never","--network","container:"+network,
               "-e","TEST_TOKEN="+token,"-e","TEST_PASSWORD="+password,
               "--mount",f"type=bind,source={fixture},target=/fixture.py,readonly",
               "python:3.12-bookworm","python","/fixture.py").decode().strip()
    try:
        for _ in range(40):
            if docker("exec",box,"python","-c",
                      'import urllib.request; print(urllib.request.urlopen("http://127.0.0.1:5101/ready").status)',
                      check=False).strip()==b"200":
                break
            time.sleep(.2)
        d={"name":"下载站点验证","base":"http://127.0.0.1:5101/storage","root":"/","token":token,
           "password":password,"enabled":True}
        catalog="/nas/"+admin.call("/nas","POST",d)["id"]
        assert admin.call(catalog+"/scan","POST")["count"]==2
        items={item["name"]:catalog+"/files/"+item["id"]+"/play" for item in admin.call(catalog+"/files")["items"]}
        def link(name):
            return admin.base+admin.call(items[name],"POST")["url"]
        get_slice(link("valid.mp4"),502)
        admin.call(catalog,"PUT",dict(d,origins=["http://127.0.0.1:5102"],revision=1))
        get_slice(link("valid.mp4"),206,b"synthetic transfer bytes")
        get_slice(link("invalid.mp4"),502)
        admin.call(catalog,"PUT",dict(d,direct=True,revision=2))
        u=urlsplit(link("valid.mp4"))
        with closing(HTTPConnection(u.hostname,u.port,timeout=5)) as conn:
            conn.request("GET",u.path)
            res=conn.getresponse()
            assert res.status==307
            assert res.getheader("Location")=="http://127.0.0.1:5101/download/valid.mp4"
            assert "no-store" in res.getheader("Cache-Control")
    finally:
        docker("stop","-t","2",box)
    print("PASS API subpath, separate download origins, credential isolation, explicit direct playback and rejected incorrect Range",flush=True)


def exercise(root,args):
    auth={"name":"馆员","password":secrets.token_urlsafe(20)}
    member={"name":"成员","password":secrets.token_urlsafe(20)}
    sample=wav()
    clip=root/"fixture.mp4"
    subprocess.run([args.ffmpeg,"-hide_banner","-loglevel","error","-f","lavfi","-i","color=c=blue:s=160x96:r=12",
                    "-t","8","-c:v","libx264","-pix_fmt","yuv420p","-movflags","+faststart",str(clip)],check=True)
    video=clip.read_bytes()
    with instance(root,args.old_image) as (guest,box):
        code=docker("exec",box,"reader-rs-server","setup-code").decode().strip()
        key=guest.call("/auth/setup","POST",dict(auth,code=code))["token"]
        admin=Client(guest.base,key)
        admin.call("/users","POST",member)
        other=guest.call("/auth/login","POST",member)["token"]
    with instance(root,args.image) as (guest,box), storage(box,sample,video) as (base,nas_token,nas):
        admin,reader=Client(guest.base,key),Client(guest.base,other)
        d={"name":"家庭存储样本","base":base,"root":FOLDER,"enabled":True,"token":nas_token}
        guest.call("/nas",status=401)
        reader.call("/nas","POST",d,403)
        admin.call("/nas","POST",dict(d,root="/不存在",token="not-valid"),502)
        assert not admin.call("/nas")
        lib=admin.call("/nas","POST",d)["id"]
        catalog="/nas/"+lib
        assert nas_token not in json.dumps(admin.call("/nas"))
        assert reader.call("/nas")==[]
        reader.call(catalog+"/files",status=404)
        assert admin.call(catalog+"/scan","POST")["count"]==203
        rows=admin.call(catalog+"/files?folder=")
        assert rows["more"] and rows["items"][0]["directory"] and rows["items"][0]["path"]=="专辑"
        item,=admin.call(catalog+"/files?"+urlencode({"folder":"专辑"}))["items"]
        assert item["name"]==NAME and item["path"]=="专辑/"+NAME
        play=catalog+"/files/"+item["id"]
        def search(client):
            return client.call("/library-search?"+urlencode({"q":"江畔","kind":"nas"}))["groups"][0]["items"]
        assert not search(reader) and search(admin)[0]["id"]==item["id"]
        all_groups=admin.call("/library-search?"+urlencode({"q":"江畔","withNas":"true"}))["groups"]
        assert any(hit["id"]==item["id"] for group in all_groups for hit in group["items"])
        grant=admin.call(play+"/play","POST")
        get_slice(guest.base+grant["url"],206,sample)
        clip_item,=admin.call(catalog+"/files?"+urlencode({"query":"家庭短片"}))["items"]
        clip_grant=admin.call(catalog+"/files/"+clip_item["id"]+"/play","POST")
        get_slice(guest.base+clip_grant["url"],206,video)
        pos=admin.call(play+"/progress","PUT",{"positionMs":3500,"revision":0})
        assert pos["revision"]==1
        admin.call(play+"/progress","PUT",{"positionMs":100,"revision":0},409)
        changes=dict(d,revision=1,members=[member["name"]]); del changes["token"]
        admin.call(catalog,"PUT",dict(changes,token="not-valid"),502)
        get_slice(guest.base+grant["url"],206,sample)
        admin.call(catalog,"PUT",changes)
        assert search(reader)[0]["id"]==item["id"]
        assert "settings" not in reader.call("/nas")[0]
        member_grant=reader.call(play+"/play","POST")
        assert member_grant["positionMs"]==0 and admin.call(play+"/play","POST")["positionMs"]==3500
        get_slice(guest.base+member_grant["url"],206,sample)
        if args.browser:
            with browser_session(guest.base,root,auth["password"]) as run:
                scenario=root/"nas-browser.cjs"
                template=Path(__file__).with_name("openlist_browser.cjs").read_text("utf8")
                scenario.write_text(template.replace("FIXTURE_NAS_CONFIG",json.dumps({"base":base,"root":FOLDER,"token":nas_token})),"utf8")
                run(scenario)
            print("PASS Edge directory, rendered player, seek, resume and whole-library search",flush=True)
        if args.apk:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,auth,scenario="android_openlist.cjs")
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
            print("PASS installed Android client played NAS audio and sought into it",flush=True)
        docker("pause",nas)
        try:
            # Pausing the backend must not rewrite the last successful scan.
            request=Request(guest.base+"/api/v1"+catalog+"/scan",method="POST",
                            headers={"Authorization":"Bearer "+key})
            try:
                HTTP.open(request,timeout=25).close()
                raise AssertionError("Outage unexpectedly scanned")
            except HTTPError as failure:
                assert failure.code==502
            # Administrators can revoke a member while the remote system is down.
            admin.call(catalog,"PUT",dict(changes,revision=2,members=[]))
            get_slice(guest.base+member_grant["url"],404)
        finally:
            docker("unpause",nas)
        assert admin.call(catalog+"/files?"+urlencode({"query":"江畔"}))["items"][0]["id"]==item["id"]
        assert not search(reader)
        check_download_boundaries(admin,box)
        restore_position=admin.call(play+"/play","POST")["positionMs"]
    restored=root/"rollback"
    database=root/"data"/"reader.sqlite3"
    with closing(sqlite3.connect(database)) as db:
        schema=db.execute("PRAGMA user_version").fetchone()[0]
    if schema==54:
        from rollback_to_0_88 import rollback as to_088
        database=to_088(database,root/"schema53")
    rollback(database,restored/"data")
    with instance(restored,args.old_image) as (guest,_):
        assert Client(guest.base,key).call("/me")["admin"]
    with instance(restored,args.image) as (guest,_):
        admin=Client(guest.base,key)
        assert admin.call(play+"/play","POST")["positionMs"]==restore_position
        with closing(sqlite3.connect(restored/"data"/"reader.sqlite3")) as db:
            assert db.execute("PRAGMA integrity_check").fetchone()==("ok",)
            assert not db.execute("PRAGMA foreign_key_check").fetchone()
    print("PASS OpenList paginated scan, private grants, exact Range, outage retention, per-account progress, rollback and re-upgrade")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for arg in ("image","old-image"):parser.add_argument("--"+arg,required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--serial")
    with tempfile.TemporaryDirectory(prefix="family-nas-") as tmp:
        exercise(Path(tmp),parser.parse_args())
