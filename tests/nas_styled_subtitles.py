"""Exercise styled NAS captions with real OpenList originals, libass and HTML video."""
import argparse
from pathlib import Path
import secrets
import subprocess
import tempfile
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, HTTP, instance
from openlist import FOLDER, docker, storage, wav
from styled_subtitles import SCRIPT, SSA, inspect, pixels, rgb


def response(url, status=200, **headers):
    try:
        reply = HTTP.open(Request(url, headers=headers), timeout=20)
    except HTTPError as error:
        reply = error
    with reply:
        assert reply.status == status, (reply.status, status)
        return reply.headers, reply.read()


def exercise(root, args):
    film = root / "original.mp4"
    subprocess.run([args.ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=black:s=160x96:r=20:d=6",
                    "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", str(film)], check=True)
    admin_form = {"name": "馆员", "password": secrets.token_urlsafe(20)}
    member_form = {"name": "成员", "password": secrets.token_urlsafe(20)}
    name = "家庭短片"
    with storage(None, wav(), film.read_bytes()) as (base, token, nas):
        def write(suffix, data):
            docker("exec", "-i", nas, "tee", "/tmp/media/" + name + suffix, data=data)
        write(".特效.ass", SCRIPT.encode("gb18030"))
        write(".旧版.ssa", SSA.encode())
        write(".故障.ass", b"[Script Info]")
        write(".替代.srt", "1\n00:00:00,400 --> 00:00:05,000\n普通字幕\n".encode())
        # A valid MP4 followed by a free-space box leaves too little of an 8 MiB cache for output.
        pad = 8 * 1024 * 1024 - len(film.read_bytes()) - 256
        write(".大版.mp4", film.read_bytes() + pad.to_bytes(4, "big") + b"free" + bytes(pad-8))
        write(".大版.ass", SCRIPT.encode())
        with instance(root, args.old_image) as (guest, old):
            code = docker("exec", old, "reader-rs-server", "setup-code").decode().strip()
            key = guest.call("/auth/setup", "POST", dict(admin_form, code=code))["token"]
            admin = Client(guest.base, key)
            admin.call("/users", "POST", member_form)
            member_key = guest.call("/auth/login", "POST", member_form)["token"]
            config = dict(name="家庭测试", base=base, root=FOLDER, members=["成员"], enabled=True)
            catalog = "/nas/" + admin.call("/nas", "POST", dict(config, token=token))["id"]
            admin.call(catalog + "/scan", "POST")
            files = admin.call(catalog + "/files?" + urlencode({"query": name + ".mp4"}))["items"]
            endpoint = catalog + "/files/" + next(f["id"] for f in files if f["name"] == name + ".mp4")
            Client(guest.base, member_key).call(endpoint + "/progress", "PUT", dict(positionMs=1100, revision=0))
        with instance(root, args.image, video_cache_mib=8) as (guest, _):
            admin, member = Client(guest.base, key), Client(guest.base, member_key)
            admin.call(catalog + "/scan", "POST")
            big = member.call(catalog + "/files?" + urlencode({"query":name + ".大版.mp4"}))["items"][0]
            big_endpoint = catalog + "/files/" + big["id"]
            sidecar, = member.call(big_endpoint + "/play", "POST")["sidecars"]
            member.call(big_endpoint + "/sidecars/" + sidecar["id"] + "/prepare", "POST", status=507, timeout=60)
            grant = member.call(endpoint + "/play", "POST")
            assert grant["positionMs"] == 1100
            tracks = {a["name"]: a["id"] for a in grant["sidecars"]}
            def prepare(asset):
                return endpoint + "/sidecars/" + asset + "/prepare"
            styled = tracks[name + ".特效.ass"]
            legacy = tracks[name + ".旧版.ssa"]
            guest.call(prepare(styled), "POST", status=401)
            member.call(prepare(tracks[name + ".替代.srt"]), "POST", status=404)
            member.call(prepare(tracks[name + ".故障.ass"]), "POST", status=400)
            url = guest.base + grant["url"] + "/styled/"
            response(url + styled, 409)
            for asset in (styled, legacy):
                assert member.call(prepare(asset), "POST", timeout=60)["ready"]
                headers, blob = response(url + asset)
                assert headers["Content-Type"] == "video/mp4" and headers["Cache-Control"] == "private, no-store"
                assert response(url + asset, 206, Range="bytes=5-94", **{"If-Range":headers["ETag"]})[1] == blob[5:95]
                copy = root / "rendered.mp4"
                copy.write_bytes(blob)
                data = rgb(args.ffmpeg, copy)
                if asset == styled:
                    inspect(data)
                else:
                    assert sum(max(p)>140 for p in pixels(data,20)) > 60
                    assert all(max(p)<40 for p in pixels(data,3))
            assert response(guest.base + grant["url"])[1] == film.read_bytes()
            print("PASS generated ASS motion, fading, overlays, Chinese text, legacy SSA, byte ranges and intact original", flush=True)
            if args.browser:
                with browser_session(guest.base, root, admin_form["password"]) as run:
                    run(Path(__file__).with_name("nas_styled_subtitles_browser.cjs"))
                print("PASS Edge changed subtitle renditions at the same time, switched to SRT and cancelled preparation", flush=True)
            if args.apk:
                adb = install_emulator_apk(args)
                run_webview(args, adb, guest.base, admin_form, "android_nas_styled_subtitles.cjs")
            previous = member.call(endpoint + "/play", "POST")["positionMs"]
            write(".特效.ass", SCRIPT.replace("中文", "新版中文字幕").encode())
            response(url + styled, 409)
            member.call(prepare(styled), "POST", status=409)
            admin.call(catalog + "/scan", "POST")
            response(url + styled, 404)
            member.call(prepare(styled), "POST", status=404)
            new = member.call(endpoint + "/play", "POST")
            replacement = next(a["id"] for a in new["sidecars"] if a["name"] == name + ".特效.ass")
            assert replacement != styled
            member.call(prepare(replacement), "POST", timeout=60)
            admin.call(catalog, "PUT", dict(config, revision=1, members=[]))
            response(guest.base + new["url"] + "/styled/" + replacement, 404)
            member.call(prepare(replacement), "POST", status=404)
        with instance(root, args.old_image) as (guest, _):
            old = Client(guest.base, key)
            old.call(catalog, "PUT", dict(config, revision=2))
            assert Client(guest.base, member_key).call(endpoint + "/play", "POST")["positionMs"] == previous
        print("PASS cache invalidation, member revocation and previous version readback", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("image","old-image","ffmpeg"):
        parser.add_argument("--" + key, required=True)
    parser.add_argument("--browser", action="store_true")
    parser.add_argument("--apk", type=Path)
    for key in ("adb","serial"):
        parser.add_argument("--" + key)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="family-nas-subtitles-") as tmp:
        exercise(Path(tmp), args)
