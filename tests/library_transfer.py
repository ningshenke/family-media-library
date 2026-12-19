"""Cold-move an isolated Compose project, including media, private records and an in-flight upload."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch
from urllib.error import URLError
from urllib.parse import urlencode

from audio_uploads import sample
from browser_session import browser_session
from music_lists import edit
from notebook import Client
from originals import files, play_bytes, scan_video
from video_versions import video

REPO=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(REPO/"ops"))
from transfer_library import MOUNT_SETTINGS, ROOTS, estimate, pack, verify_or_restore


def run(*args, env=None):
    return subprocess.check_output(list(map(str,args)),env=env,text=True,encoding="utf8",timeout=160).strip()


def compose(project, envfile, *overrides):
    clean={k:v for k,v in os.environ.items() if not k.startswith(("COMPOSE_","READER_RS_"))}
    args=["docker","compose","--env-file",envfile,"-p",project,"-f",REPO/"compose.yaml"]
    for file in overrides:
        args+=["-f",file]
    return lambda *cmd: run(*args,*cmd,env=clean)


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        return sock.getsockname()[1]


def expect_failure(task, message):
    try: task()
    except (ValueError,FileExistsError) as exc:
        assert message.lower() in str(exc).lower(), (message, str(exc))
    else: raise AssertionError("Expected refusal: "+message)


def login(guest, credentials):
    return Client(guest.base,guest.call("/auth/login","POST",credentials)["token"])


def seed(room, guest, box, owner, member):
    code=run("docker","exec",box,"reader-rs-server","setup-code")
    admin=Client(guest.base,guest.call("/auth/setup","POST",owner|{"code":code})["token"])
    admin.call("/users","POST",member)
    user=login(guest,member)
    book=admin.call("/books?"+urlencode({"name":"渡口记.txt"}),"POST","晨𠮷初渡，舟行不息。".encode())["id"]
    user.call("/books/"+book+"/progress","PUT",dict(page=0,offset=3,revision=0))
    user.call("/books/"+book+"/review","PUT",dict(revision=0,body="河口的清晨"))
    user.call("/books/"+book+"/bookmarks","POST",dict(page=0,offset=3))
    scan_video(admin)
    movie=user.call("/videos")[0]["id"]
    user.call("/videos/"+movie+"/progress","PUT",dict(positionMs=2300,durationMs=7000,revision=0))
    tracks={}
    for kind in ("music","audiobooks"):
        admin.call("/"+kind+"/scan","POST")
        entry=next(f for path,f in files(admin,kind).items() if path.endswith(".wav"))
        tracks[kind]=entry["id"]
        if kind=="music":
            edit(user,"favorites","add",track=entry["id"])
            grant=user.call("/music/queue/play","POST",{"list":"favorites"})
            api="/music/player"
        else:
            album=user.call("/audiobooks")["books"][0]["id"]
            grant=user.call("/audiobooks/"+album+"/play","POST")
            api="/listen"
        player=Client(guest.base,grant["control"])
        player.call(api,"PUT",dict(chapter=entry["id"],positionMs=1700,durationMs=8000,revision=player.call(api)["progress"]["revision"]))
    data=sample(48,48000)
    task=admin.call("/audio-uploads","POST",dict(music=True,folder="续传",name="候船.wav",size=len(data),sha256=hashlib.sha256(data).hexdigest()))
    assert 0<task["chunkSize"]<len(data)
    admin.call("/audio-uploads/"+task["id"]+"?offset=0","PUT",data[:task["chunkSize"]])
    admin.call("/admin/backups/webdav","PUT",dict(url="https://backup.invalid/room",username="fixture",password=secrets.token_urlsafe(16),limitMiB=64),204)
    admin.call("/admin/backups","POST",{"operation":"create"},202)
    for _ in range(100):
        job=admin.call("/admin/backups/job")
        if job["state"]=="complete":break
        assert job["state"]=="running", job["state"]
        time.sleep(.1)
    else:raise RuntimeError("Local application backup did not finish")
    prior=admin.call("/admin/backups")[0]
    return dict(book=book,movie=movie,tracks=tracks,task=task,prior=prior["sha256"])


def use_library(guest, owner, member, ids, raw_video, *, resume):
    admin=login(guest,owner)
    user=login(guest,member)
    assert admin.call("/admin/backups")[0]["sha256"]==ids["prior"]
    assert admin.call("/admin/backups/webdav")["hasPassword"]
    book="/books/"+ids["book"]
    assert "舟行不息" in user.call(book+"/pages/0")["text"]
    assert user.call(book)["offset"]==3
    assert user.call(book+"/review")["body"]=="河口的清晨" and admin.call(book+"/review")["body"]==""
    assert user.call("/me/notebook/export")["bookmarks"][0]["quote"].startswith("渡")
    film=ids["movie"]
    assert next(v for v in user.call("/videos") if v["id"]==film)["progress"]["positionMs"]==2300
    play_bytes(user,user.call("/videos/"+film+"/play","POST")["src"],raw_video)
    assert "zh" in str(user.call("/videos/"+film+"/subtitles"))
    for kind,track in ids["tracks"].items():
        if kind=="music":
            assert track in [row["id"] for row in user.call("/music/lists/favorites")["tracks"]]
            grant=user.call("/music/queue/play","POST",{}); api="/music/player"
        else:
            album=user.call("/audiobooks")["books"][0]["id"]
            grant=user.call("/audiobooks/"+album+"/play","POST"); api="/listen"
        plan=Client(guest.base,grant["control"]).call(api)
        assert plan["progress"]["positionMs"]==1700, (kind,plan["progress"]["positionMs"])
        play_bytes(user,"/api/v1/play/audio/"+grant["stream"]+"/"+track,sample(8))
    if resume:
        task=ids["task"]; base="/audio-uploads/"+task["id"];data=sample(48,48000)
        resumed=admin.call("/audio-uploads","POST",dict(music=True,folder="续传",name="候船.wav",
            size=len(data),sha256=hashlib.sha256(data).hexdigest()))
        assert resumed["id"]==task["id"] and resumed["received"]==task["chunkSize"]
        offset=task["chunkSize"]
        while offset<len(data):
            chunk=data[offset:offset+task["chunkSize"]]
            admin.call(base+"?offset="+str(offset),"PUT",chunk)
            offset+=len(chunk)
        assert admin.call(base+"/finish","POST")["state"]=="published"
        admin.call("/music/scan","POST")
        assert any(p.endswith("/候船.wav") for p in files(admin,"music"))


@contextmanager
def linux_host(package,checksum,image,helper):
    # Docker Desktop Linux volume and subpath mounts give the target real POSIX permissions.
    volume="family-transfer-"+secrets.token_hex(6)
    run("docker","volume","create","--label","family.fixture="+volume,volume)
    cid=None
    try:
        run("docker","run","--rm","--pull","never","--network","none",
            "--mount",f"type=bind,source={package},target=/package,readonly",
            "--mount",f"type=bind,source={REPO/'ops'},target=/ops,readonly",
            "--mount",f"type=volume,source={volume},target=/newhost",helper,"python","/ops/transfer_library.py",
            "restore","/package","/newhost/library","--sha256",checksum,"--owner","10001:10001")
        args=["docker","run","-d","--pull","never","--network","bridge","-p","127.0.0.1::5890"]
        for name,path in MOUNT_SETTINGS.items():args+=["-e",name+"="+path]
        for name in (*ROOTS,"cache","music/.family-inbox","audiobooks/.family-inbox"):
            mount=f"type=volume,source={volume},volume-subpath=library/{name},target=/{name}"
            args+=["--mount",mount+(",readonly" if name in ("music","audiobooks") else "")]
        cid=run(*args,image)
        guest=Client("http://"+run("docker","port",cid,"5890/tcp"))
        for _ in range(100):
            try:guest.call("/health");break
            except (URLError,ConnectionError):time.sleep(.15)
        else:raise RuntimeError("Linux recovery did not start")
        yield guest
    finally:
        if cid:run("docker","rm","-f",cid)
        if run("docker","volume","inspect","--format",'{{index .Labels "family.fixture"}}',volume)==volume:
            run("docker","volume","rm",volume)


def windows_roundtrip(root, other, args, package, checksum, owner, member, ids, raw_movie, secret):
    import transfer_library as transfer
    from windows_comic_upgrade import windows_host

    command = (sys.executable, "-X", "utf8", REPO/"ops"/"transfer_library.py")
    windows = root/"桌面 & 资料"
    content = other/"家庭原件"
    profile = windows/"host.restore.xml"
    marker = content/".family-library-id"
    expect_failure(lambda:verify_or_restore(package,checksum,windows,desktop_content=windows),"outside")
    expect_failure(lambda:verify_or_restore(package,checksum,windows,desktop_content=other),"exist")
    assert not windows.exists()
    full=shutil.disk_usage(root)._replace(free=0)
    with patch("transfer_library.shutil.disk_usage", return_value=full):
        expect_failure(lambda:verify_or_restore(package,checksum,windows,desktop_content=content),"free")
    assert not windows.exists() and not content.exists()
    run(*command,"restore",package,windows,"--desktop-content",content,"--sha256",checksum)
    assert (content/"书籍/空书夹").is_dir() and (content/"影片/渡口短片.mp4").read_bytes()==raw_movie
    assert not (windows/"cache/regenerable").exists() and not (windows/"compose.restore.json").exists()
    assert json.loads((windows/"compose-environment.json").read_bytes())["TTS_API_KEY"]==secret
    assert secret.encode() not in profile.read_bytes()
    instance = marker.read_bytes()
    marker.write_bytes(b"0"*36)
    try:
        expect_failure(lambda:transfer.pack_desktop(profile,root/"wrong-drive"),"do not match")
        assert not (root/"wrong-drive").exists()
    finally:
        marker.write_bytes(instance)
    expect_failure(lambda:transfer.pack_desktop(profile,content/"recursive"),"outside")
    # Activation must be opt-in and never target the operator's real profile.
    account = root/"new-account"
    account.mkdir()
    private = account/"FamilyMediaLibrary/Profile/host.xml"
    isolated = dict(os.environ,LOCALAPPDATA=str(account))
    run(*command,"activate-desktop",windows,"--desktop-content",content,env=isolated)
    assert private.read_bytes()==profile.read_bytes()
    with patch.dict(os.environ, {"LOCALAPPDATA":str(account)}):
        expect_failure(lambda:transfer.activate_desktop(windows,content),"already exists")
        assert private.read_bytes()==profile.read_bytes()
    desktop_package = root/"Windows 备份"
    with windows_host(windows,args.windows_host,desktop_content=content) as (guest,_):
        assert guest.call("/instance")["desktopInstance"]==instance.decode()
        use_library(guest,owner,member,ids,raw_movie,resume=False)
        sizes=json.loads(run(*command,"estimate","--desktop-profile",private,root))
        assert all(size>0 for size in sizes["bytesByRoot"].values())
        user=login(guest,member)
        book="/books/"+ids["book"]
        original=transfer.transfer_file
        changed=False

        def concurrent(*params):
            nonlocal changed
            if not changed:
                changed=True
                for offset in (4,3):
                    user.call(book+"/progress","PUT",dict(page=0,offset=offset,revision=user.call(book)["revision"]))
            return original(*params)

        failed=root/"interrupted"
        with patch.object(transfer,"transfer_file",concurrent):
            expect_failure(lambda:transfer.pack_desktop(profile,failed),"changed")
        assert changed and (failed/transfer.PENDING).exists() and not (failed/transfer.MANIFEST).exists()
        receipt=run(*command,"pack","--desktop-profile",private,desktop_package).split("manifest_sha256=")[1]
        run(*command,"verify",desktop_package,"--sha256",receipt)
        # Keep the original partial upload in the backup, then finish it
        # independently on the Windows service and on the recovered copy.
        use_library(guest,owner,member,ids,raw_movie,resume=True)
        if args.browser:
            with browser_session(guest.base,root,member["password"]) as ui:
                assert "decodedRecoveredMedia" in ui(Path(__file__).with_name("library_transfer_browser.cjs"))
    manifest=(desktop_package/transfer.MANIFEST).read_bytes()
    assert instance not in manifest and secret.encode() not in manifest and str(root).encode() not in manifest
    again=root/"另一台电脑"
    fresh=other/"独立原件"
    verify_or_restore(desktop_package,receipt,again,desktop_content=fresh)
    assert (fresh/".family-library-id").read_bytes()!=instance
    with patch.dict(os.environ, {"LOCALAPPDATA":str(account)}):
        expect_failure(lambda:transfer.activate_desktop(again,content),"do not match")
        expect_failure(lambda:transfer.activate_desktop(again,fresh),"already exists")
        assert private.read_bytes()==profile.read_bytes()
    with windows_host(again,args.windows_host,desktop_content=fresh) as (guest,_):
        use_library(guest,owner,member,ids,raw_movie,resume=True)
    print("PASS Compose to Windows to fresh Windows, separate roots, new volume IDs, "
          "interrupted writes, restored media, resumed upload",flush=True)
    if args.linux_helper:
        with linux_host(desktop_package,receipt,args.image,args.linux_helper) as linux:
            use_library(linux,owner,member,ids,raw_movie,resume=True)
        print("PASS Windows desktop backup to Linux volume with UID 10001 and both audio inboxes",flush=True)
    with (desktop_package/"videos/渡口短片.mp4").open("r+b") as out:
        out.write(b"!")
    broken=root/"broken"
    rejected=other/"rejected"
    expect_failure(lambda:verify_or_restore(desktop_package,receipt,broken,desktop_content=rejected),"checksum")
    for directory in (broken,rejected):
        assert (directory/transfer.PENDING).exists()
    assert not (broken/"host.restore.xml").exists() and not (rejected/".family-library-id").exists()
    print("PASS damaged desktop restore created neither a launch profile nor a valid content marker",flush=True)


def exercise(root,args):
    owner={"name":"馆员","password":secrets.token_urlsafe(22)}
    member={"name":"家人","password":secrets.token_urlsafe(22)}
    origin=root/"original";origin.mkdir()
    for name in (*ROOTS,"cache","music/.family-inbox","audiobooks/.family-inbox"):
        (origin/name).mkdir(mode=0o777);(origin/name).chmod(0o777)
    clip=origin/"videos"/"渡口短片.mp4"
    video(args.ffmpeg,clip,7);raw_movie=clip.read_bytes()
    (origin/"videos"/"渡口短片.zh.srt").write_text("1\n00:00:00,200 --> 00:00:02,000\n渡口\n",encoding="utf8")
    inbox=origin/"music"/".family-inbox"/"原声";inbox.mkdir()
    (inbox/"渡口序曲.wav").write_bytes(sample(8));(inbox/"渡口序曲.lrc").write_text("[00:01.00]潮水",encoding="utf8")
    stories=origin/"audiobooks"/"河口故事";stories.mkdir();(stories/"渡口首章.wav").write_bytes(sample(8))
    (origin/"books"/"空书夹").mkdir()
    (origin/"cache"/"regenerable").write_text("synthetic cache",encoding="utf8")
    original_env=root/"source.env";source_port=free_port()
    original_env.write_text("\n".join(["READER_RS_BIND=127.0.0.1",f"READER_RS_PORT={source_port}"]+
        ["READER_RS_"+name.upper()+"='"+(origin/name).as_posix()+"'" for name in (*ROOTS,"cache")])+"\n",encoding="utf8")
    fixture_secret="fixture-"+secrets.token_hex(4)+"$literal # quotes'\""
    original_override=root/"source.json";network=root/"loopback.json"
    config={"image":args.image,"network_mode":"bridge"}
    original_override.write_text(json.dumps({"services":{"server":config|{"environment":{"TTS_API_KEY":fixture_secret.replace("$","$$")}}}}),encoding="utf8")
    network.write_text(json.dumps({"services":{"server":config}}),encoding="utf8")
    original=compose("family-src-"+secrets.token_hex(4),original_env,original_override)
    target=None
    source_removed=False
    try:
        original("up","-d","--no-build","--pull","never","--wait")
        box=original("ps","-q","server")
        guest=Client(f"http://127.0.0.1:{source_port}")
        ids=seed(origin,guest,box,owner,member)
        package=root/"携带副本";restored=root/"恢复 $书房"
        with patch.dict(os.environ, {"DOCKER_HOST":"ssh://fixture.invalid", "DOCKER_CONTEXT":""}):
            expect_failure(lambda: estimate(box,root),"local engine")
        predicted=estimate(box,root)
        assert predicted["estimatedBytes"]>4*1024*1024 and predicted["destinationFreeBytes"]>0
        expect_failure(lambda:pack(box,package),"stop")
        assert not package.exists()
        original("stop","server")
        # This empty history directory must survive, while the regenerable cache must not.
        (origin/"backups"/"empty-history").mkdir()
        expect_failure(lambda:pack(box,origin/"books"/"recursive"),"outside")
        if args.large_file:
            size=2**32+65537
            if shutil.disk_usage(root).free<4*size: raise RuntimeError("Select a test volume with at least 17.2 GB free")
            large=origin/"videos"/"large-object.bin"
            with large.open("xb") as stream:
                stream.seek(size-3);stream.write(b"END")
        checksum=pack(box,package)
        version,n,total=verify_or_restore(package,checksum)
        assert version>=60 and n>7 and total>4*1024*1024
        assert not (package/"cache").exists() and (package/"backups"/"empty-history").is_dir()
        expect_failure(lambda:verify_or_restore(package,"0"*64,restored),"digest")
        assert not restored.exists()
        new_port=free_port()
        verify_or_restore(package,checksum,restored,port=new_port)
        expect_failure(lambda:verify_or_restore(package,checksum,restored),"exist")
        assert not (restored/"cache"/"regenerable").exists() and (restored/"books"/"空书夹").is_dir()
        assert (restored/"music"/".family-inbox"/"原声"/"渡口序曲.lrc").read_bytes()==(inbox/"渡口序曲.lrc").read_bytes()
        assert (restored/"videos"/clip.name).read_bytes()==raw_movie
        if os.name!="nt":
            # Local-host fixture: allow the container UID through our private test directories.
            # The Linux-volume scenario verifies an actual private UID 10001 restore.
            for p in restored.rglob("*"):
                if p.parts[len(restored.parts)] in (*ROOTS,"cache"):p.chmod(0o777 if p.is_dir() else 0o666)
        original("down")
        source_removed=True
        target=compose("family-dst-"+secrets.token_hex(4),restored/"recovery.env",restored/"compose.restore.json",network)
        target("up","-d","--no-build","--pull","never","--wait")
        running=json.loads(run("docker","inspect",target("ps","-q","server")))[0]
        assert "TTS_API_KEY="+fixture_secret in running["Config"]["Env"]
        assert all(Path(m["Source"]).resolve()==(restored/m["Destination"].lstrip("/")).resolve() for m in running["Mounts"])
        assert {m["Destination"] for m in running["Mounts"] if not m["RW"]}=={"/music","/audiobooks"}
        new_guest=Client(f"http://127.0.0.1:{new_port}")
        use_library(new_guest,owner,member,ids,raw_movie,resume=True)
        if args.browser:
            with browser_session(new_guest.base,root,member["password"]) as ui:
                assert "decodedRecoveredMedia" in ui(Path(__file__).with_name("library_transfer_browser.cjs"))
        print("PASS empty Compose destination: exact nine binds, fresh login, book position, notes, video and audio playback, resumed upload",flush=True)
        if args.windows_host:
            with tempfile.TemporaryDirectory(dir=args.content_parent) as other:
                windows_roundtrip(root,Path(other).resolve(),args,package,checksum,owner,member,ids,raw_movie,fixture_secret)
        if args.large_file:
            large=restored/"videos"/"large-object.bin"
            assert large.stat().st_size==size
            sha=hashlib.sha256()
            with large.open("rb") as data:
                while block:=data.read(1024*1024):sha.update(block)
            entry=next(e for e in json.loads((package/"library-manifest.json").read_bytes())["entries"] if e["path"]=="videos/large-object.bin")
            assert entry["sha256"]==sha.hexdigest()
            print(f"PASS {size} byte original, SHA-256 checked on the restored file",flush=True)
            return
        if args.linux_helper:
            with linux_host(package,checksum,args.image,args.linux_helper) as linux:
                use_library(linux,owner,member,ids,raw_movie,resume=True)
            print("PASS native Linux volume, private UID 10001, all four original roots and writable upload inboxes",flush=True)
        # Change just one byte in a disposable copy. The clean package and restored service stay usable.
        bad=root/"damaged";shutil.copytree(package,bad)
        with (bad/"videos"/clip.name).open("r+b") as out:out.write(b"!")
        failed=root/"failed"
        expect_failure(lambda:verify_or_restore(bad,checksum,failed),"checksum")
        assert (failed/".transfer-incomplete").exists() and not (failed/"compose.restore.json").exists()
        assert verify_or_restore(package,checksum)==(version,n,total)
        print("PASS running and overlapping source refused, independent receipt, damaged content rejected, partial restore disabled",flush=True)
    finally:
        if target:target("down")
        if not source_removed:original("down")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--image",required=True)
    p.add_argument("--ffmpeg",default="ffmpeg")
    p.add_argument("--browser",action="store_true")
    p.add_argument("--large-file",action="store_true",help="Also restore and re-hash a generated file larger than 4 GiB")
    p.add_argument("--linux-helper",help="Locally available Python Docker image for the POSIX-volume restore")
    p.add_argument("--windows-host",type=Path,help="Also restore via an isolated Windows Host folder")
    p.add_argument("--content-parent",type=Path,help="Parent for a disposable desktop content folder, optionally on a second drive")
    p.add_argument("--work-parent",type=Path)
    args=p.parse_args()
    with tempfile.TemporaryDirectory(dir=args.work_parent) as room:
        exercise(Path(room).resolve(),args)
