"""Exercise audiobook selections, revision conflicts and recovery with generated WAVs."""
import argparse
from contextlib import closing, contextmanager
from pathlib import Path
import secrets
import sqlite3
import subprocess
import tempfile
import time
from urllib.request import Request

from audio_uploads import sample
from browser_session import browser_session
from notebook import Client, HTTP, instance
from windows_comic_jackets import schema
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change, route
from rollback_to_0_255_30 import rollback


@contextmanager
def docker_host(root, image, setup=False):
    with instance(root, image, audio=True) as (guest, tag):
        code = subprocess.check_output(["docker", "exec", tag, "reader-rs-server", "setup-code"],
                                       text=True).strip() if setup else ""
        yield guest, code


def prepare(root):
    for n, name in enumerate(["山间", "湖边"]):
        path = root / "audiobooks" / name
        path.mkdir(parents=True)
        for i in range(1, 3):
            number = n*2+i
            (path / f"故事{number}.wav").write_bytes(sample(40+number))


def setup(guest, code, login):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    client.call("/audiobooks/scan", "POST")
    files = client.call(ROUTE)
    by_name = {f["title"]: f for f in files["files"]}
    first, skip, second, last = [by_name[f"故事{i}"] for i in range(1, 5)]
    assert first["parent"] == skip["parent"] != second["parent"] == last["parent"]
    refs = [dict(kind="audiobooks", id=f["id"]) for f in (first, second, last)]
    folder = change(client, ROUTE, files, op="create", category="folder", name="散步", files=refs)
    fid = folder["groups"][0]["id"]
    groups = change(client, ROUTE, folder, op="create", category="tag", name="故事", files=refs[:2])
    tag = next(g["id"] for g in groups["groups"] if g["id"] != fid)
    return client, (first, skip, second, last), fid, tag


def album(client, item):
    grant = client.call("/audiobooks/"+item["parent"]+"/play", "POST")
    return Client(client.base, grant["control"])


def point(item, ms, revision):
    return dict(chapter=item["id"], positionMs=ms, durationMs=(40+int(item["title"][-1]))*1000,
                revision=revision)


def large_selection(root, host, client):
    # Only the catalog and scope size are under test here. Real WAV playback
    # above the first page boundary would otherwise require thousands of files.
    with closing(sqlite3.connect(root / "data/reader.sqlite3")) as db, db:
        db.execute("INSERT INTO audio_books VALUES('many','many','长篇')")
        db.executemany("""INSERT INTO audio_chapters(id,book,digest,path,title,mime,size,mtime_ns,
                          ordinal,available,is_music) VALUES(?,'many',?,?,?,'audio/mpeg',10,0,?,1,0)""",
                       ((str(i), str(i), f"{i}.mp3", f"长篇{i}", i) for i in range(1, 2002)))
    with windows_host(root, host) as (guest, _):
        client.base = guest.base
        view = dict(space="all", kind="audiobooks", q="长篇", order="title", page=0)
        data = client.call(route(**view))
        scope = dict(owner=data["owner"], snapshot=data["snapshot"], view=view, exclude=True, items=[])
        body = dict(scope=scope, index=1999)
        url = "/me/organizer/listen"
        preview = client.call("/me/organizer/playback", "POST", body)
        assert preview["spoken"] == 2001 and preview["spokenLimit"] == 2000
        client.call(url, "POST", body, 400)
        scope["items"] = [dict(kind="audiobooks", id="2")]
        grant = client.call(url, "POST", body)
        plan = Client(guest.base, grant["control"]).call("/listen")
        assert len(plan["chapters"]) == 2000 and plan["playFrom"]["chapter"] == "2001"
        assert plan["chapters"][1]["id"] == "3"
        search = dict(scope=scope, kind="spoken", page=0, q="长篇2001")
        listed = client.call("/me/organizer/starts", "POST", search)
        assert listed["total"] == 1 and listed["rows"][0]["index"] == 1999
    print("PASS 2001 catalog rows, exclude one across pages, start at chapter 2000")


def exercise(root, serve, host, old):
    prepare(root)
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    with serve(root, old or host, setup=True) as (guest, code):
        client, rows, folder, tag = setup(guest, code, login)
        first, skip, second, last = rows
        client.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        album(client, second).call("/listen", "PUT", point(second, 8000, 0))
    if old:
        schema(root, 68)

    with serve(root, host) as (guest, _):
        client.base = member.base = guest.base
        view = dict(space="folder", group=folder, order="title", page=0)
        result = client.call(route(**view))
        assert result["playable"] == 3
        scope = dict(owner=result["owner"], snapshot=result["snapshot"], view=view, exclude=True, items=[])
        body = dict(scope=scope, index=0)
        url = "/me/organizer/listen"
        guest.call(url, "POST", body, 401)
        member.call(url, "POST", body, 409)
        client.call(url, "POST", dict(body, index=3), 400)
        preview = client.call("/me/organizer/playback", "POST", body)
        assert preview["spoken"] == 3 and [i["title"] for i in preview["listenWindow"]] == [
            "故事1", "故事3", "故事4"]
        subset = dict(scope, items=[dict(kind="audiobooks", id=last["id"])])
        quick = client.call(url, "POST", dict(scope=subset, index=1))
        plan = Client(guest.base, quick["control"]).call("/listen")
        assert [p["id"] for p in plan["chapters"]] == [first["id"], second["id"]]
        assert plan["playFrom"] == dict(chapter=second["id"], positionMs=8000)
        grant = client.call(url, "POST", body)
        player = Client(guest.base, grant["control"])
        stream = "/play/audio/"+grant["stream"]+"/"
        with HTTP.open(Request(guest.base+"/api/v1"+stream+second["id"],
                               headers={"Range": "bytes=0-3"})) as response:
            assert response.status == 206 and response.read() == b"RIFF"
        guest.call(stream+skip["id"], status=401)
        player.call("/listen", "PUT", point(skip, 500, 0), 404)
        player.call("/listen/rate", "PUT", dict(percent=100))
        now = int(time.time()*1000)
        spans = [dict(start=now-2000, end=now)]
        player.call("/listen/activity", "PUT", dict(spans=spans), 400)
        player.call("/listen/activity", "PUT", dict(spans=spans, part=skip["id"]), 404)
        player.call("/listen/activity", "PUT", dict(spans=spans, part=second["id"]))
        saved = player.call("/listen", "PUT", point(first, 41000, 0))
        assert saved["revision"] == 1
        assert player.call("/listen", "PUT", point(first, 41000, 0)) == saved
        player.call("/listen", "PUT", point(second, 1, 0), 409)
        recovery = dict(id=grant["recovery"])
        member.call("/listen/recover", "POST", recovery, 404)
        restored = client.call("/listen/recover", "POST", recovery)
        player.call("/listen", status=401)
        player = Client(guest.base, restored["control"])
        assert player.call("/listen")["playFrom"] == dict(chapter=second["id"], positionMs=8000)
        player.call("/listen", "PUT", point(second, 9000, 1))
        album(client, second).call("/listen", "PUT", point(second, 10000, 2))
        player.call("/listen", "PUT", point(second, 100, 2), 409)
        client.call("/listen/recover", "POST", recovery, 409)
        print("PASS cross-work resume, ticket scope, isolation, lost acknowledgement and stale device")

        starts = "/me/organizer/starts"
        query = dict(scope=scope, kind="spoken", q="湖边 故事", page=0)
        match = client.call(starts, "POST", query)
        assert [item["index"] for item in match["rows"]] == [1, 2]
        assert match["recent"]["index"] == 1 and match["recent"]["position"] == 10000
        assert client.call(starts, "POST", dict(query, q="故事2"))["total"] == 0
        mine = dict(space="all", page=0, order="title")
        visible = member.call(route(**mine))
        personal = dict(scope, view=mine, owner=visible["owner"], snapshot=visible["snapshot"])
        assert member.call(starts, "POST", dict(query, scope=personal))["recent"] is None
        assert album(client, second).call("/listen")["progress"]["revision"] == 3
        with browser_session(guest.base, root, login["password"]) as run:
            out = run(Path(__file__).with_name("group_listening_browser.cjs"))
            assert "listeningListOK" in out.split("### Ran Playwright code")[0], out[:330]
        assert client.call("/me/organizer/playback", "POST", body)["queueRevision"] == preview["queueRevision"]
        change(client, ROUTE, client.call(ROUTE), op="hideTag", group=tag, hidden=True)
        client.call(url, "POST", body, 409)
        client.call(starts, "POST", query, 409)
        print("PASS Web playback, previous/next, chapter start, queue preserved and hidden group refused")

    def check(guest):
        client.base = member.base = guest.base
        for item in (first, second):
            assert album(member, item).call("/listen")["progress"]["revision"] == 0
        assert album(client, first).call("/listen")["progress"]["positionMs"] == 41000
        assert album(client, second).call("/listen")["progress"]["positionMs"] >= 10000
        assert client.call(route(**view))["total"] == 1

    with serve(root, host) as (guest, _):
        check(guest)
        print("PASS independent progress and tag hiding after server restart")
    if old:
        schema(root, 73)
        copy = root / "rollback"
        rollback(root / "data/reader.sqlite3", copy / "data")
        for binary, version in [(old, 68), (host, 73)]:
            with serve(copy, binary) as (guest, _):
                check(guest)
            schema(copy, version)
        print("PASS 68 to 71, previous Windows host on rollback copy, second upgrade")
    if serve is windows_host:
        large_selection(root, host, client)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    parser.add_argument("--old-host", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), windows_host if args.host else docker_host, args.host or args.image, args.old_host)
