"""Local video poster extraction, permissions, stale inputs and reversible upgrade."""
import argparse
from contextlib import closing
from io import BytesIO
from pathlib import Path
import secrets
import shutil
import sqlite3
import tempfile
from urllib.parse import urlencode
from urllib.request import Request

from PIL import Image
from browser_session import browser_session
from notebook import Client, HTTP
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_film_search import prepare_catalog, seed_catalog
from rollback_to_0_163 import rollback


def picture(client, video, source, percent=None):
    url = client.base + "/api/v1/videos/" + video + "/poster"
    if percent is not None:
        url += "?percent=" + str(percent)
    request = Request(url, headers={"Authorization": "Bearer " + client.token})
    with HTTP.open(request, timeout=15) as reply:
        assert reply.status == 200 and "no-store" in reply.headers["Cache-Control"]
        assert reply.headers["x-poster-source"] == source
        work = reply.headers["x-poster-work"]
        rev = int(reply.headers["x-poster-revision"])
        blob = reply.read()
        with Image.open(BytesIO(blob)) as img:
            assert img.width <= 480 and img.height <= 720 and not img.getexif()
            img.load()
        return blob, urlencode(dict(work=work, revision=rev))


def exercise(root, args):
    prepare_catalog(root, args.ffmpeg)
    login = dict(name="馆员", password=secrets.token_hex(12))
    member = dict(name="家人", password=secrets.token_hex(12))
    with windows_host(root, args.old_host, setup=True) as (guest, code):
        admin, shows, versions, single = seed_catalog(guest, code, login)
        admin.call("/users", "POST", member)
        other = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        path = "/videos/"+versions[1]+"/poster"
        admin.call(path, status=204)
        before = admin.call("/watch-history")
    db = root/"data"/"reader.sqlite3"
    with closing(sqlite3.connect(db)) as conn:
        assert conn.execute("PRAGMA user_version").fetchone() == (62,)
    with windows_host(root, args.host) as (guest, _):
        admin.base = other.base = guest.base
        guest.call(path, status=401)
        other.call(path+"?percent=42", status=403)
        admin.call(path+"?percent=100", status=400)
        auto, stamp = picture(other, versions[1], "frame")
        assert auto == picture(admin, versions[1], "frame", 20)[0]
        chosen = picture(admin, versions[1], "frame", 75)[0]
        assert auto != chosen
        picture(other, single, "sidecar")
        other.call(path+"?"+stamp,"PUT",chosen,403)
        admin.call(path+"?"+stamp,"PUT",b"broken",400)
        admin.call(path+"?"+stamp,"PUT",chosen,204)
        saved, current = picture(other, versions[0], "custom")
        assert current != stamp and saved == picture(admin, versions[1], "custom")[0]
        admin.call(path+"?"+stamp,"DELETE",status=409)
        other.call(path+"?"+current,"DELETE",status=403)
        admin.call(path+"?"+current,"DELETE",status=204)
        assert picture(other, versions[1], "frame")[0] == auto
        print("PASS schema 62 upgrade, authenticated capture, version scope, reset and stale editor", flush=True)

        # The UI selects the second season, saves a frame for the entire series,
        # and uploads an image to a standalone film.
        Image.new("RGB",(1,1),"red").save(root/"custom.png")
        with browser_session(guest.base,root,login["password"]) as run:
            result = run(Path(__file__).with_name("video_posters_browser.cjs"))
            assert "postersOK" in result.split("### Ran Playwright code")[0]
        series = [picture(other, row["id"], "custom")[0] for row in shows]
        assert len(set(series)) == 1
        saved, _ = picture(other, single, "custom")
        with Image.open(BytesIO(saved)) as img:
            assert img.size == (1,1) and img.convert("RGB").getpixel((0,0))[0] > 220
        # Leave progress and the original untouched. A changed file must never
        # inherit a cached or uploaded cover until the scan resolves its ID.
        original = root/"videos"/"群山余晖.webm"
        original.rename(root/"videos"/"改名后.webm")
        other.call("/videos/"+single+"/poster", status=204)
        scan_video(admin)
        assert picture(other, single, "custom")[0] == saved
        original = root/"videos"/"改名后.webm"
        original.write_bytes(original.read_bytes()+b"new identity")
        other.call("/videos/"+single+"/poster", status=204)
        scan_video(admin)
        new = next(v["id"] for v in admin.call("/videos") if v["title"] == "改名后" and v["available"])
        assert new != single and picture(other, new, "frame")[0] != saved
        assert admin.call("/watch-history") == before
        print("PASS series, upload, member view, rename, replacement and untouched playback", flush=True)
    older = root/"rollback"
    copy = rollback(db, older/"data")
    shutil.copytree(root/"videos",older/"videos")
    with windows_host(older, args.old_host) as (guest, _):
        admin.base = guest.base
        assert admin.call("/watch-history") == before
        assert picture_legacy(admin, shows[0]["id"]) != series[0]
    with windows_host(older, args.host) as (guest, _):
        admin.base = other.base = guest.base
        assert picture(other,shows[-1]["id"],"custom")[0] == series[0]
        assert admin.call("/watch-history") == before
    for source in (db,copy):
        with closing(sqlite3.connect(source)) as conn:
            assert conn.execute("PRAGMA user_version").fetchone() == (65,)
            assert conn.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
            assert not conn.execute("PRAGMA foreign_key_check").fetchone()
    print("PASS snapshot, boot on previous release, re-upgrade and poster recovery")


def picture_legacy(client, ident):
    req = Request(client.base+"/api/v1/videos/"+ident+"/poster",
                  headers={"Authorization":"Bearer "+client.token})
    with HTTP.open(req,timeout=8) as r:
        return r.read()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("host","old-host","ffmpeg"):
        parser.add_argument("--"+name, required=True, type=Path)
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
