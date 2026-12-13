"""Verify grouped downloads on a packaged loopback server using generated media."""
import argparse
from pathlib import Path
import secrets
import sqlite3
import tempfile

from audio_uploads import sample
from browser_session import browser_session
from notebook import Client
from originals import scan_video
from windows_cinema import prepare
from windows_comic_upgrade import windows_host


def library(root, ffmpeg):
    prepare(root, ffmpeg)
    clip = (root / "videos/群山来信/群山来信.S01E01.webm").read_bytes()
    other = root / "videos/别册"
    other.mkdir()
    (other / "群山来信.S01E01.webm").write_bytes(clip + b"alternate")
    (root / "videos/群山来信/群山来信.S01E04.webm").write_bytes(clip + b"four")
    for i, name in enumerate(["潮声", "纸船", "星空", "第一章", "第二章", "第三章"]):
        folder = root / ("music/港湾" if i < 3 else "audiobooks/山居笔记")
        folder.mkdir(parents=True, exist_ok=True)
        (folder / (name + ".wav")).write_bytes(sample(41 + i))


def indexed_series(root, admin):
    # Offline metadata comes from the local index. No real network share is used.
    with sqlite3.connect((root / "data/reader.sqlite3").as_uri()+"?mode=rw", uri=True) as db:
        db.execute("""INSERT INTO nas_libraries
            (id,name,base,root,token,password,origins,shared,enabled,direct,revision)
            VALUES('lib','放映室','https://example.invalid','/','','','[]',0,1,0,1)""")
        db.execute("INSERT INTO nas_works(id,library,kind,title,folder) VALUES('show','lib','series','远方','/')")
        db.execute("""INSERT INTO nas_files(id,library,path,name,mime,size,modified,available)
            VALUES('clip','lib','/序.webm','序.webm','video/webm',100,'1',1)""")
        db.execute("INSERT INTO nas_work_items(file,work,ordinal,season,episode) VALUES('clip','show',3,2,4)")
    db.close()
    member=dict(name="家人",password=secrets.token_hex(14))
    admin.call("/users","POST",member)
    other=Client(admin.base,admin.call("/auth/login","POST",member)["token"])
    request=[dict(kind="video",work="clip",library="lib")]
    endpoint="/offline/media/positions"
    assert other.call(endpoint,"POST",request)==[dict(key="nas/clip",unavailable=True)]
    assert not other.call("/offline/media?kind=nas")["items"]
    item,=admin.call("/offline/media?kind=nas")["items"]
    expected=dict(id="show",title="远方",season=2,episode=4)
    assert item["series"]==expected
    saved=admin.call("/nas/lib/files/clip/download-progress","PUT",dict(positionMs=2000,
        revision=0,workRevision=item["progress"]["workRevision"],collectionId="show",finished=False))
    entry,=admin.call(endpoint,"POST",request)
    assert entry["meta"]==dict(series=expected,collection="远方",ordinal=3)
    assert entry["progress"]==saved and saved["playOrder"]>0
    print("PASS stored NAS episode metadata, member permissions and play order",flush=True)


def exercise(root, args):
    library(root, args.ffmpeg)
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        indexed_series(root, admin)
        for kind in ("music", "audiobooks"):
            admin.call("/"+kind+"/scan", "POST")
        scan_video(admin)
        items = admin.call("/offline/media?kind=video")["items"]
        assert len(items) == 6 and len(set(m["series"]["id"] for m in items)) == 2
        first = next(m["id"] for m in items if m["series"]["season"] == 1 and m["series"]["episode"] == 1
                     and sum(r["series"]["id"] == m["series"]["id"] for r in items) == 5)
        admin.call("/videos/" + first + "/progress", "PUT",
                   dict(positionMs=7000, durationMs=48000, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            assert "setsOK" in run(Path(__file__).with_name("media_sets_browser.cjs"))
        saved = [m for m in admin.call("/offline/media?kind=video")["items"] if m["progress"]["revision"]]
        assert len(saved) == 2
        assert all(m["series"]["season"] == 1 for m in saved)
        assert next(m for m in saved if m["id"] == first)["progress"]["positionMs"] >= 47000
        assert next(m for m in saved if m["id"] != first)["progress"]["positionMs"] == 11000
        print("PASS grouped audio and series, search, old downloads, offline continuity, gaps, individual sync")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
