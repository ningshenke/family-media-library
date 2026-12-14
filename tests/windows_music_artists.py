"""Tagged local music, compilation credits and per-account artist playback."""
import argparse
from contextlib import closing
import json
import sqlite3
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from music_lists import detail
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_embedded_art import artwork
from windows_home import position


def prepare(root, ffmpeg):
    # Album credit, album, title, performer and track number.
    songs = [
        ("群星", "四季来信", "晚风", "林川", 1),
        ("群星", "四季来信", "雨声", "南星", 2),
        ("群星", "四季来信", "向海", "林川", 3),
        ("林川", "山野", "晚风", "林川", 1),
        ("林川", "山野", "归来", "", 2),
        ("Echo", "在路上", "City", "Echo", 1),
        ("Echo", "在路上", "Hill", "ECHO", 2),
        ("", "未整理", "无名", "", 1),
        ("双人声", "山野", "远行", "林川", 1),
        ("桥", "河岸", "桥边", "河 & 山 / 2026", 1),
    ]
    for i, (credit, album, title, artist, number) in enumerate(songs):
        dest = root/"music"/(credit or "Other")/album/f"{i}.mp3"
        dest.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([ffmpeg, "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
                        f"sine=frequency={175+i*30}:duration=65", "-c:a", "libmp3lame",
                        "-metadata", f"title={title}", "-metadata", f"album={album}",
                        "-metadata", f"artist={artist}", "-metadata", f"album_artist={credit}",
                        "-metadata", f"track={number}", dest], check=True, timeout=20)
        if credit:
            (dest.parent/"cover.png").write_bytes(artwork([0, 0, 0, 1, 1, 2, 2, 2, 2, 1][i]))


def seed(guest, code, account):
    admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
    scan = admin.call("/music/scan", "POST", timeout=50)
    assert not scan["failed"] and scan["tracks"] == 10, scan
    return admin


def tracks(client, **values):
    return client.call("/music/artists/tracks?"+urlencode(dict(name="林川") | values))


def play(client, data, status=200, song=None, **params):
    return client.call("/music/queue/play", "POST", dict(
        artist=dict(name="林川", snapshot=data["snapshot"], **params), track=song), status=status)


def paging_fixture(root, book):
    # Catalog pagination only. Never try to stream these synthetic index rows.
    with closing(sqlite3.connect(root/"data/reader.sqlite3")) as db, db:
        db.execute("pragma foreign_keys=on")
        for n in range(2052):
            song = f"fixture-{n:04}"
            artist = "Large" if n<=2000 else f"Guest {n}"
            db.execute("""INSERT INTO audio_chapters
                (id,book,digest,path,title,mime,size,mtime_ns,ordinal,available,is_music)
                VALUES(?,?,?,?,?,'audio/mpeg',1,0,?,1,1)""",
                (song,book,song,song+".mp3",song,n+100))
            db.execute("INSERT INTO music_tags VALUES(?,?)",(song,json.dumps(dict(artist=artist))))
        db.execute("UPDATE audio_chapters SET available=0 WHERE id='fixture-2051'")


def paging(client):
    first = client.call("/music/artists?q=guest")
    second = client.call("/music/artists?q=guest&offset=48")
    assert first["next"] == 48 and second["next"] is None
    names = [a["name"] for a in first["artists"]+second["artists"]]
    assert names == [f"Guest {n}" for n in range(2001,2051)]
    start = tracks(client,name="Large")
    end = tracks(client,name="Large",offset=start["limit"])
    assert end["total"] == start["total"] == 2001
    assert [s["id"] for s in start["tracks"]+end["tracks"]] == [f"fixture-{n:04}" for n in range(2001)]
    assert tracks(client,name="Large",q="2000")["tracks"] == end["tracks"]
    for scope,offset in [(start,0),(end,2000)]:
        client.call("/music/queue/play","POST",dict(artist=dict(
            name="Large",snapshot=scope["snapshot"],offset=offset)))
        assert [t["id"] for t in detail(client)["tracks"]] == [s["id"] for s in scope["tracks"]]
    print("PASS 50 artists over two pages and queue groups of 2000 + 1, including search beyond the first 2000")


def exercise(root, args):
    prepare(root, args.ffmpeg)
    login = dict(name="馆员", password=secrets.token_hex(15))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = seed(guest, code, login)
        other = dict(name="家人", password=secrets.token_hex(14))
        admin.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        for path in ["/music/artists", "/music/artists/tracks?name="]:
            guest.call(path, status=401)
        artists = admin.call("/music/artists")["artists"]
        assert [(a["name"].lower(),a["tracks"],a["albums"]) for a in artists] == [
            ("林川",5,3),("echo",2,1),("南星",1,1),("河 & 山 / 2026",1,1),("",1,1)], artists
        assert len(member.call("/music/artists?q=Ec")["artists"]) == 1
        assert tracks(admin, name="河 & 山 / 2026")["total"] == 1
        assert tracks(admin, name="")["tracks"][0]["title"] == "无名"
        fallback = tracks(admin,q="归来")["tracks"][0]
        assert fallback["artist"] == "林川"
        assert all(t["artist"] == "林川" for t in admin.call("/music/albums/"+fallback["book"])["tracks"])
        songs = tracks(admin)
        assert songs["total"] == 5 and len(songs["albums"]) == 3
        assert len(tracks(admin,q="晚风")["tracks"]) == 2
        album = next(a for a in songs["albums"] if a["title"] == "四季来信")
        subset = tracks(admin,book=album["id"])
        assert [s["title"] for s in subset["tracks"]] == ["晚风","向海"]
        grant = play(member, subset, book=album["id"])
        control = Client(guest.base,grant["control"])
        position(control,"/music/player",1,7800,65000)
        saved = detail(member)
        wrong = tracks(admin,name="南星")["tracks"][0]["id"]
        play(member,songs,404,wrong)
        assert detail(member) == saved
        path = "/music/tracks/"+subset["tracks"][1]["id"]+"/metadata"
        original = admin.call(path)
        adjusted = dict(original,fields=dict(artist="南星"))
        member.call(path,"PUT",adjusted,status=403)
        admin.call(path,"PUT",adjusted)
        assert tracks(member)["total"] == 4
        after_edit = detail(member)
        assert after_edit["revision"] == saved["revision"]
        assert [t["id"] for t in after_edit["tracks"]] == [t["id"] for t in saved["tracks"]]
        assert after_edit["tracks"][1]["artist"] == "南星"
        play(member,songs,409)
        assert detail(member) == after_edit
        admin.call(path,"PUT",dict(original,revision=admin.call(path)["revision"]))
        assert tracks(member) == songs
        assert detail(admin)["tracks"] == []
        assert [t["title"] for t in detail(member)["tracks"]] == ["晚风","向海"]
        print("PASS artist grouping, album-only credit, corrections, stale and invalid selections, isolation",flush=True)
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as run:
                try:
                    assert "artistsReady" in run(Path(__file__).with_name("music_artists_browser.cjs"))
                finally:
                    if args.screens:
                        for image in root.glob("artist*.png"):
                            shutil.copyfile(image,args.screens/image.name)
            assert [t["title"] for t in detail(admin)["tracks"]] == ["晚风","晚风"]
            assert detail(member) == saved
            print("PASS browser search, compilation, live queue, duplicate titles, favorites and filtered playback")
    paging_fixture(root, album["id"])
    with windows_host(root, args.host) as (guest,_):
        session = Client(guest.base,guest.call("/auth/login","POST",other)["token"])
        grant = session.call("/music/queue/play","POST",{})
        plan = Client(guest.base,grant["control"]).call("/music/player")
        assert plan["playFrom"]["chapter"] == subset["tracks"][1]["id"]
        assert plan["playFrom"]["positionMs"] == 7800
        paging(Client(guest.base,guest.call("/auth/login","POST",login)["token"]))
    print("PASS cross-session queue and listening position after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    parser.add_argument("--screens", type=Path)
    parser.add_argument("--browser", action="store_true")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
