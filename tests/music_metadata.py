"""Shared track metadata on an isolated two-account library, including version rollback."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from audio_uploads import sample
from browser_session import browser_session
from music_lists import detail, edit, until
from notebook import Client, instance

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
from rollback_to_0_83 import rollback

LOOKUP = "/admin/music/lookup"


def live_lookup(client, body):
    for delay in (0, 10, 60):
        if delay:
            time.sleep(delay)
        try:
            return client.call(LOOKUP,"POST",body)
        except AssertionError as error:
            if error.args[0][1]!=429 or delay==60:
                raise
            print("MusicBrainz busy, waiting before next live attempt",flush=True)


def exercise(root, args):
    room = root / "library"
    folder = room / "music" / "家中专辑"
    folder.mkdir(parents=True)
    file = folder / "甲曲.wav"
    data = sample(35)
    file.write_bytes(data)
    (folder / "乙曲.wav").write_bytes(sample(34))
    audio = room / "audiobooks" / "故事"
    audio.mkdir(parents=True)
    (audio / "第一章.wav").write_bytes(sample(12))
    login = dict(name="馆员", password=secrets.token_urlsafe(22))
    member = dict(name="听众", password=secrets.token_urlsafe(22))
    with instance(room, args.old_image, audio=True) as (guest, cid):
        code = subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin = Client(guest.base, guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/users","POST",member)
        reader = Client(guest.base, guest.call("/auth/login","POST",member)["token"])
        admin.call("/music/scan","POST")
        admin.call("/audiobooks/scan","POST")
        album = reader.call("/music/albums")["albums"][0]["id"]
        album_path = "/music/albums/"+album
        titles = {t["title"]:t["id"] for t in reader.call(album_path)["tracks"]}
        song, other = titles["甲曲"], titles["乙曲"]
        path = "/music/tracks/"+song+"/metadata"
        playlist = reader.call("/music/lists","POST",dict(name="家庭歌单"))["id"]
        for song_id in [other,song]:
            edit(reader,playlist,"add",track=song_id)
        edit(reader,"favorites","add",track=song)
        grant = reader.call("/music/queue/play","POST",dict(list=playlist,revision=detail(reader,playlist)["revision"]))
        player = Client(guest.base,grant["control"])
        plan = player.call("/music/player")
        point = player.call("/music/player","PUT",dict(chapter=song,positionMs=3400,durationMs=35000,revision=plan["progress"]["revision"]))
    def verify(title,artist,release,date):
        tracks=reader.call(album_path)["tracks"]
        item=next(t for t in tracks if t["id"]==song)
        assert (item["title"],item["artist"],item["releaseTitle"],item["releaseDate"])==(title,artist,release,date)
        mine=detail(reader,playlist)["tracks"]
        assert [t["id"] for t in mine]==[other,song]
        assert (mine[1]["title"],mine[1]["artist"],mine[1]["album"])==(title,artist,release)
        assert [t["id"] for t in detail(reader,"favorites")["tracks"]]==[song]
        plan=player.call("/music/player")
        assert plan["progress"]==point and any(t["id"]==song and t["title"]==title and t["album"]==release for t in plan["chapters"])
        offline=reader.call("/offline/media?"+urlencode(dict(kind="music",q=title)))["items"]
        assert any(t["id"]==song and t["work"]==album and t["collection"]==release and t["detail"]==artist for t in offline)
        for term in (title,artist,release):
            assert song in str(reader.call("/library-search?"+urlencode(dict(q=term,kind="music"))))
            assert album in str(reader.call("/music/albums?"+urlencode(dict(q=term))))
        assert file.read_bytes()==data
    with instance(room,args.image,audio=True) as (guest,_):
        reader.base=admin.base=player.base=guest.base
        old=admin.call(path)
        guest.call(LOOKUP,"POST",dict(title="晴天"),401)
        reader.call(LOOKUP,"POST",dict(title="晴天"),403)
        admin.call(LOOKUP,"POST",dict(title=""),400)
        reader.call(path,"PUT",old,403)
        admin.call(path,"PUT",dict(old,recording="invalid"),400)
        book_chapter=reader.call("/offline/media?kind=audiobook")["items"][0]["id"]
        admin.call("/music/tracks/"+book_chapter+"/metadata",status=404)
        admin.call(LOOKUP,"POST",dict(title="https://example.invalid/some-file"),400)
        if args.live_id or args.apk:
            mbid="1366b057-6d90-4880-a1ba-9b8029bc759c"
            found=live_lookup(admin,dict(title=mbid))
            by_link=admin.call(LOOKUP,"POST",dict(title="https://musicbrainz.org/recording/"+mbid))
            assert len(found)==1 and found==by_link and found[0]["title"]=="Imagine" and found[0]["releases"]
            print("PASS live MusicBrainz recording by ID and link, credited artist and editions",flush=True)
        if args.live:
            body=dict(title="晴天",artist="周杰倫")
            live=live_lookup(admin,body)
            assert len(live)>=2 and any(r["releases"] and "周" in r["artist"] for r in live)
            assert live==admin.call(LOOKUP,"POST",body) and admin.call(path)==old
            assert any(w["id"]=="Q155653" for w in admin.call("/admin/films/lookup","POST",{"query":"千与千寻"}))
            print("PASS live recording and release lookup; film lookup still works",flush=True)
        def race(title):
            try:
                return admin.call(path,"PUT",dict(old,fields=dict(title=title)))["revision"]
            except AssertionError as e:
                assert e.args[0][1]==409
                return 0
        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(race,["改名一","改名二"]))==[0,1]
        now=admin.call(path)
        req=dict(now, fields=dict(title="整理曲名",artist="测试艺人",album="测试发行",date="2002-01"))
        saved=admin.call(path,"PUT",req)
        assert saved==admin.call(path,"PUT",req)
        admin.call(path,"PUT",dict(saved,original=dict(old["original"],title="过期资料")),409)
        admin.call("/music/scan","POST")
        verify("整理曲名","测试艺人","测试发行","2002-01")
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as run:
                run(Path(__file__).with_name("music_metadata_browser.cjs"))
            verify("网页选曲","测试艺人","测试发行","2002-01")
            print("PASS browser candidate selection, cancel, partial save and offline metadata refresh",flush=True)
        if args.apk:
            adb=install_emulator_apk(args)
            try:
                run_webview(args,adb,guest.base,login,scenario="android_music_metadata.cjs")
                def now_playing():
                    session=adb("shell","dumpsys","media_session")
                    return "PLAYING(3)" in session and any("description=" in line and "Imagine" in line and "Lennon" in line for line in session.splitlines())
                until(now_playing,"corrected Android system playback title and artist")
            finally: adb("shell","am","force-stop","dev.readerrs.app")
            result=reader.call(path)
            fields=result["fields"]
            assert fields["title"]=="Imagine" and "Lennon" in fields["artist"] and result["release"] and result["recording"]
            verify(fields["title"],fields["artist"],fields["album"],fields["date"])
            print("PASS installed Android app matched real recording and release and played corrected system metadata",flush=True)
        saved=admin.call(path)
        blank=admin.call(path,"PUT",dict(saved,fields={},recording=None,release=None))
        assert next(t for t in reader.call(album_path)["tracks"] if t["id"]==song)["title"]=="甲曲"
        saved=admin.call(path,"PUT",dict(saved,revision=blank["revision"]))
    copy=root/"older"
    copy.mkdir()
    rollback(room/"data"/"reader.sqlite3",copy/"data")
    for name in ("music","audiobooks"):
        shutil.copytree(room/name,copy/name)
    with instance(copy,args.old_image,audio=True) as (guest,_):
        reader.base=admin.base=guest.base
        admin.call("/music/scan","POST")
        assert any(t["id"]==song and t["title"]=="甲曲" for t in reader.call(album_path)["tracks"])
        assert [t["id"] for t in detail(reader,playlist)["tracks"]]==[other,song]
    with instance(copy,args.image,audio=True) as (guest,_):
        reader.base=admin.base=player.base=guest.base
        admin.call("/music/scan","POST")
        assert reader.call(path)==saved
        fields=saved["fields"]
        verify(fields["title"],fields["artist"],fields["album"],fields["date"])
    print("PASS original tags, admin scope, retry, concurrent edits, clear, scan, queue, offline catalog and rollback/re-upgrade",flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--image",required=True)
    p.add_argument("--old-image",required=True)
    p.add_argument("--browser",action="store_true")
    p.add_argument("--live",action="store_true")
    p.add_argument("--live-id",action="store_true",help="exercise real recording detail separately from keyword search")
    p.add_argument("--apk",type=Path)
    p.add_argument("--adb",default="adb")
    p.add_argument("--serial")
    args=p.parse_args()
    if args.apk and not (args.live or args.live_id):p.error("Android matching requires --live or --live-id")
    with tempfile.TemporaryDirectory(prefix="family-music-") as temp:exercise(Path(temp),args)
