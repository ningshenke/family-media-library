"""Measure first and warm subtitle discovery against movies larger than the staging quota."""
import argparse
from http.client import HTTPConnection
from urllib.parse import urlsplit
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
import json
from pathlib import Path
import secrets
import struct
import subprocess
import tempfile
import time

from notebook import Client, instance
from openlist import docker
from timed_text_movies import movies, painted
from nas_styled_downloads import media


def grow_mdat(source,target,length):
    data=source.read_bytes()
    offset=0
    while offset+8<=len(data):
        size,kind=struct.unpack_from(">I4s",data,offset)
        if size<8:raise ValueError("unexpected test atom")
        if kind==b"mdat":
            with target.open("wb") as f:
                f.write(data[:offset]);f.write(struct.pack(">I",size+length))
                f.write(data[offset+4:offset+size])
                f.seek(length,1);f.write(data[offset+size:]);f.truncate()
            return
        offset+=size
    raise AssertionError("missing media atom")


def samples(root,ffmpeg):
    mp4,mov=movies(root,ffmpeg)
    front=root/"fast.mp4"
    subprocess.run([ffmpeg,"-v","error","-i",str(mp4),"-map","0","-c","copy","-movflags","+faststart",str(front)],check=True)
    assert front.read_bytes().index(b"moov")<front.read_bytes().index(b"mdat")
    assert mov.read_bytes().index(b"moov")>mov.read_bytes().index(b"mdat")
    grow_mdat(front,root/"head.mp4",32*1024**2)
    grow_mdat(mov,root/"tail.mov",32*1024**2)
    grow_mdat(mp4,root/"small.mp4",1024**2)
    # Valid free atoms spaced across more distinct pages than the ranged probe budget.
    raw=mov.read_bytes();at=raw.index(b"moov")-4
    with (root/"dense.mov").open("wb") as f:
        f.write(raw[:at])
        for _ in range(140):
            f.write(struct.pack(">I4s",262144,b"free"));f.seek(262144-8,1)
        f.write(raw[at:])
    subprocess.run([ffmpeg,"-v","error","-i",str(mp4),"-map","0:v","-c","copy",str(root/"plain.mp4")],check=True)
    # A second container with real moving video, audio-free and two subtitle streams.
    subprocess.run([ffmpeg,"-v","error","-f","lavfi","-i","testsrc2=s=640x360:r=25:d=30",
                    "-i",str(root/"zh.srt"),"-i",str(root/"en.srt"),"-map","0:v","-map","1:s","-map","2:s",
                    "-c:v","libx264","-threads","2","-preset","ultrafast","-crf","12",
                    "-c:s","srt",str(root/"family.mkv")],check=True)
    assert (root/"family.mkv").stat().st_size>8*1024**2


@contextmanager
def origin(container,root,token):
    fixture=Path(__file__).with_name("nas_probe_origin.py").resolve()
    box=docker("run","--rm","-d","--pull=never","--network","container:"+container,
               "--mount",f"type=bind,source={fixture},target=/origin.py,readonly",
               "--mount",f"type=bind,source={root.resolve()},target=/samples,readonly",
               "-e","TEST_TOKEN="+token,"python:3.12-bookworm","python","/origin.py").decode().strip()
    def control(path,check=True):
        raw=docker("exec",box,"python","-c",
                   'import urllib.request,sys;print(urllib.request.urlopen("http://127.0.0.1:5103/"+sys.argv[1]).read().decode())',path,check=check)
        return json.loads(raw) if raw else None
    try:
        for _ in range(60):
            if control("stats",False) is not None:break
            time.sleep(.1)
        yield control
    finally:docker("stop","-t","1",box)


def exercise(root,args):
    room=root/"room";room.mkdir()
    files=root/"films";files.mkdir();samples(files,args.ffmpeg)
    admin_form=dict(name="馆员",password=secrets.token_urlsafe(22))
    member_form=dict(name="家人",password=secrets.token_urlsafe(22))
    token=secrets.token_urlsafe(24)
    config=dict(name="家庭试映",base="http://127.0.0.1:5103",root="/",members=["家人"],enabled=True)
    with instance(room,args.old_image,video_cache_mib=8) as (guest,container), origin(container,files,token) as control:
        code=docker("exec",container,"reader-rs-server","setup-code").decode().strip()
        admin_key=guest.call("/auth/setup","POST",dict(admin_form,code=code))["token"]
        admin=Client(guest.base,admin_key)
        admin.call("/users","POST",member_form)
        key=guest.call("/auth/login","POST",member_form)["token"]
        catalog="/nas/"+admin.call("/nas","POST",dict(config,token=token))["id"]
        admin.call(catalog+"/scan","POST")
        paths={f["name"]:catalog+"/files/"+f["id"] for f in admin.call(catalog+"/files")["items"]}
        for name in ("head.mp4","tail.mov","family.mkv"):
            Client(guest.base,key).call(paths[name]+"/embedded-subtitles","POST",status=507)
        assert not control("stats")
    with instance(room,args.image,video_cache_mib=8) as (guest,container), origin(container,files,token) as control:
        admin,member=Client(guest.base,admin_key),Client(guest.base,key)
        def tracks(name,status=200):
            return member.call(paths[name]+"/embedded-subtitles","POST",status=status,timeout=90)
        def reads(name):
            return [r for r in control("stats") if r["name"]==name]
        for name in ("head.mp4","tail.mov","family.mkv","plain.mp4"):
            got=tracks(name)["tracks"]
            assert len(got)==(0 if name=="plain.mp4" else 2),got
            observed=reads(name)
            assert all(r["requested"] and r["written"]==r["last"]-r["first"]+1 for r in observed)
            total=sum(r["written"] for r in observed);size=(files/name).stat().st_size
            assert observed and total<=2*1024**2,(name,total,size)
            if name=="tail.mov": assert any(r["first"]>size-1024**2 for r in observed)
            assert tracks(name)["tracks"]==got and reads(name)==observed
            print(f"PASS {name}: {total:,} of {size:,} bytes in {len(observed)} ranges; repeat read no movie bytes",flush=True)
        choice,=[a for a in tracks("fallback.mp4")["tracks"] if "英语" in a["name"] or "English" in a["name"]]
        assert [bool(r["requested"]) for r in reads("fallback.mp4")]==[True,False]
        base=paths["fallback.mp4"]+"/sidecars/"+choice["id"]
        member.call(base+"/download","POST",timeout=60)
        _,data=media(guest.base+"/api/v1"+base+"/download",key)
        copy=root/"chosen.mp4";copy.write_bytes(data);painted(args.ffmpeg,copy,True)
        tracks("oversize.mp4",507)
        assert all(r["requested"] for r in reads("oversize.mp4"))
        full=tracks("dense.mov",507)
        assert "暂存原片" in str(full) and len(reads("dense.mov"))==128
        for name,status in [("wrong.mov",502),("short.mov",502),("changed.mov",409)]:
            tracks(name,status)
            assert all(r["requested"] for r in reads(name))
        print("PASS ignored Range falls back within quota; invalid ranges, short bodies and changed validators are rejected",flush=True)
        addr=urlsplit(guest.base)
        with closing(HTTPConnection(addr.hostname,addr.port,timeout=10)) as conn:
            conn.request("POST","/api/v1"+paths["cancel.mov"]+"/embedded-subtitles",headers={"Authorization":"Bearer "+key})
            for _ in range(40):
                if reads("cancel.mov"):break
                time.sleep(.1)
            else:raise AssertionError("cancel probe never started")
        # Closing the real HTTP client while a range is outstanding releases the processor slot.
        time.sleep(.3)
        assert len(tracks("after.mp4")["tracks"])==2
        control("release-cancel")
        assert len(reads("cancel.mov"))==1
        print("PASS cancelling discovery releases its slot while the upstream request is still held",flush=True)
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending=pool.submit(tracks,"revoked.mov",404)
            for _ in range(40):
                if reads("revoked.mov"):break
                time.sleep(.1)
            else:raise AssertionError("probe never requested the held page")
            admin.call(catalog,"PUT",dict(config,revision=1,members=[]))
            control("release");pending.result(timeout=30)
        assert len(reads("revoked.mov"))==1
        before=reads("head.mp4");tracks("head.mp4",404);assert reads("head.mp4")==before
        print("PASS withdrawal during a cold probe stops later ranges; warm metadata also requires access",flush=True)
        admin.call(catalog,"PUT",dict(config,revision=2))
    with instance(room,args.image,video_cache_mib=80) as (guest,container), origin(container,files,token) as control:
        member=Client(guest.base,key)
        found=member.call(paths["dense.mov"]+"/embedded-subtitles","POST",timeout=90)["tracks"]
        requests=control("stats")
        assert len(found)==2 and len(requests)==129 and requests[-1]["requested"] is None
        print("PASS high-seek movie recovers both tracks through full staging when quota permits",flush=True)


if __name__=="__main__":
    ap=argparse.ArgumentParser(description=__doc__)
    for k in ("image","old-image","ffmpeg"):ap.add_argument("--"+k,required=True)
    args=ap.parse_args()
    with tempfile.TemporaryDirectory(prefix="family-range-probe-") as tmp:
        exercise(Path(tmp),args)
