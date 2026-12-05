"""Send synthetic paths to a recording model and verify approved classifications across clients."""
import argparse
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from audio_uploads import sample
from browser_session import browser_session
from family_search import find
from music_lists import until
from notebook import Client, instance
from openlist import docker
from originals import scan_video
from reading_ai import model

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_96 import rollback

ROOT = "/media-classes"
SETTINGS = "/settings/reading-ai"


def settings(admin, **values):
    current = admin.call(SETTINGS)
    current.pop("hasKey")
    return admin.call(SETTINGS, "PUT", current | values)


def exercise(root, args):
    library = root/"library"
    tracks = library/"music"/"唱片"
    tracks.mkdir(parents=True)
    for index in range(9):
        (tracks/f"乐曲{index}.wav").write_bytes(sample(1, 8000+index*2))
    stories = library/"audiobooks"/"故事"
    stories.mkdir(parents=True)
    (stories/"第一章.wav").write_bytes(sample())
    films = library/"videos"/"剧场"
    films.mkdir(parents=True)
    subprocess.run([args.ffmpeg,"-nostdin","-v","error","-f","lavfi","-i",
        "testsrc2=size=96x64:rate=4:duration=1","-c:v","libx264","-threads","1",
        str(films/"Harbor.S01E01.mp4")],check=True,timeout=40)
    login = dict(name="馆员",password=secrets.token_urlsafe(20))
    member = dict(name="家人",password=secrets.token_urlsafe(20))
    secret = secrets.token_urlsafe(18)
    with instance(library,args.old_image,audio=True,videos=True) as (guest,box):
        code = docker("exec",box,"reader-rs-server","setup-code").decode().strip()
        admin = Client(guest.base,guest.call("/auth/setup","POST",login|dict(code=code))["token"])
        admin.call("/users","POST",member)
        reader = Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        admin.call("/music/scan","POST")
        admin.call("/audiobooks/scan","POST")
        scan_video(admin)
    with instance(library,args.image,audio=True,videos=True) as (guest,box), model(box,secret) as stats:
        admin.base = reader.base = guest.base
        assert admin.call(SETTINGS)["allowMedia"] is False
        scope = {"kind":"music","folder":"唱片"}
        guest.call(ROOT,status=401)
        reader.call(ROOT,status=403)
        reader.call(ROOT,"POST",scope,403)
        admin.call(ROOT,"POST",scope,403)
        settings(admin,allowMedia=True,endpoint="http://127.0.0.1:5129/chat",model="retry-once",key=secret)
        assert not reader.call("/reading-ai")["enabled"]
        admin.call(ROOT,"POST",scope|dict(folder="../books"),400)
        plan = admin.call(ROOT,"POST",scope)
        path = ROOT+"/"+str(plan["id"])
        batch = path+"/batches/0"
        assert [len(b["items"]) for b in plan["batches"]]==[8,1]
        files = [x["path"] for x in plan["batches"][0]["items"]]
        assert files==[f"唱片/乐曲{i}.wav" for i in range(8)] and stats()["count"]==0
        for url,method,data in [(path,"GET",None),(batch,"POST",None),(path+"/review","POST",{"paths":files,"approve":True}),(path,"DELETE",None)]:
            reader.call(url,method,data,403)
        admin.call(batch,"POST",status=502)
        assert stats()["last"]=={"paths":files}
        assert admin.call(path)["batches"][0]["state"]=="retry"
        admin.call(batch,"POST")
        admin.call(batch,"POST",status=409)
        assert stats()["count"]==2 and not find(reader,"音乐","music")["music"]["items"]
        admin.call(path+"/review","POST",{"paths":[files[0]],"approve":True})
        admin.call(path+"/review","POST",{"paths":[files[1]],"approve":False})
        hits = find(reader,"音乐","music")["music"]["items"]
        assert [h["title"] for h in hits]==["乐曲0"] and "音乐" in hits[0]["detail"]
        # A changed index must not attach a finished suggestion to a replacement.
        (tracks/"乐曲2.wav").write_bytes(sample(2))
        admin.call("/music/scan","POST")
        admin.call(path+"/review","POST",{"paths":[files[3],files[2]],"approve":True},409)
        assert admin.call(path)["batches"][0]["items"][3]["decision"] is None
        settings(admin,model="slow")
        admin.call(path+"/batches/1","POST",status=409)
        def plan_for(kind):
            return ROOT+"/"+str(admin.call(ROOT,"POST",{"kind":kind})["id"])
        video = plan_for("videos")
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(admin.call,video+"/batches/0","POST",None,404)
            until(lambda:stats()["last"]=={"paths":["剧场/Harbor.S01E01.mp4"]},"model received film path")
            admin.call(video+"/batches/0","POST",status=409)
            admin.call(video,"DELETE")
            future.result()
        interrupted = plan_for("audiobooks")
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(admin.call,interrupted+"/batches/0","POST",None,403)
            until(lambda:stats()["last"]=={"paths":["故事/第一章.wav"]},"running audiobook batch")
            settings(admin,allowMedia=False)
            future.result()
        stopped = admin.call(interrupted)["batches"][0]
        assert stopped["state"]=="retry" and stopped["raw"] is None
        assert stopped["items"][0]["suggestion"] is None
        settings(admin,allowMedia=True,model="fixture")
        audio = plan_for("audiobooks")
        admin.call(audio+"/batches/0","POST")
        assert stats()["last"]=={"paths":["故事/第一章.wav"]}
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as ui:
                assert "acceptedFilm" in ui(Path(__file__).with_name("media_classes_browser.cjs"))
            assert find(reader,"剧集","videos")["videos"]["items"][0]["type"] in ("episode","film")
        if args.serial:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,login,"android_media_classes.cjs")
                assert find(reader,"音乐","audiobooks")["audiobooks"]["items"][0]["title"]=="第一章"
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")
        settings(admin,memberLimit=1)
        limited = plan_for("audiobooks")
        before = stats()["count"]
        admin.call(limited+"/batches/0","POST",status=429)
        assert stats()["count"]==before and admin.call(limited)["batches"][0]["state"]=="ready"
        settings(admin,memberLimit=40)
        if args.real_endpoint:
            settings(admin,endpoint=args.real_endpoint,model="family-test",key="")
            real = plan_for("videos")
            admin.call(real+"/batches/0","POST",timeout=100)
            result=admin.call(real)["batches"][0]["items"][0]
            assert result["path"]=="剧场/Harbor.S01E01.mp4" and result["suggestion"]=="series", result
            print("PASS local instruction model classified the synthetic episode as series",flush=True)
        settings(admin,endpoint="http://127.0.0.1:5129/chat",model="fixture",key=secret)
        lease = plan_for("videos")
        print("PASS upgrade default, shared quotas and approvals, exact payload, retry, stale file, cancellation and role isolation",flush=True)
    # Recreate the persisted state left by a crash after reserving a batch, before an answer.
    with closing(sqlite3.connect(library/"data"/"reader.sqlite3")) as db:
        db.execute("UPDATE media_class_batches SET state='sending',started=unixepoch()-121 WHERE job=?",
                   [int(lease.rsplit("/",1)[1])])
        db.commit()
    with instance(library,args.image,audio=True,videos=True) as (guest,box), model(box,secret) as stats:
        admin.base = reader.base = guest.base
        assert admin.call(lease)["batches"][0]["state"]=="retry" and stats()["count"]==0
        admin.call(lease+"/batches/0","POST")
        assert stats()["count"]==1 and admin.call(lease)["batches"][0]["state"]=="done"
        settings(admin,allowMedia=False)
        assert admin.call(path)["batches"][0]["items"][0]["decision"]=="approved"
        assert [h["title"] for h in find(reader,"音乐","music")["music"]["items"]]==["乐曲0"]
        admin.call(path,"DELETE")
        assert len(find(reader,"音乐","music")["music"]["items"])==1
    prior=root/"rollback"
    rollback(library/"data"/"reader.sqlite3",prior/"data")
    with instance(prior,args.old_image,audio=True,videos=True) as (guest,_):
        admin.base = reader.base = guest.base
        assert "allowMedia" not in admin.call(SETTINGS)
        assert not find(reader,"音乐","music")["music"]["items"]
        assert find(reader,"乐曲0","music")["music"]["items"]
    with instance(prior,args.image,audio=True,videos=True) as (guest,_):
        admin.base=guest.base
        assert not admin.call(SETTINGS)["allowMedia"] and not admin.call(ROOT)["jobs"]
    print("PASS restart, independently downgraded database and re-upgrade",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--real-endpoint")
    args=parser.parse_args()
    with tempfile.TemporaryDirectory() as room:
        exercise(Path(room),args)
