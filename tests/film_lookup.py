"""Movie matching on generated media. Live queries send only named public works."""
import argparse
import hashlib
from pathlib import Path
import secrets
import subprocess
import tempfile

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, instance
from originals import scan_video

LOOKUP = "/admin/films/lookup"


def exercise(root, args):
    videos = root / "videos"
    videos.mkdir()
    videos.chmod(0o777)
    file = videos / "fixture.mp4"
    subprocess.run([args.ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                    "testsrc2=size=160x90:rate=10:duration=4", "-c:v", "libx264",
                    "-threads", "1", str(file)], check=True, timeout=40)
    identity = hashlib.sha256(file.read_bytes()).hexdigest()
    path = "/videos/" + identity
    auth = dict(name="馆员", password=secrets.token_urlsafe(20))
    member = dict(name="观众", password=secrets.token_urlsafe(20))
    with instance(root, args.old_image or args.image, videos=True) as (guest, cid):
        code = subprocess.check_output(["docker", "exec", cid, "reader-rs-server", "setup-code"], text=True).strip()
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(auth, code=code))["token"])
        admin.call("/users", "POST", member)
        reader = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        scan_video(admin)
        old = admin.call(path + "/metadata", "PUT", dict(revision=0, title="本地片名", year=None,
                                                        genre="", synopsis="馆员原有介绍"))
        reader.call(path + "/progress", "PUT", dict(positionMs=1700, durationMs=4000, revision=0))
    with instance(root, args.image, videos=True) as (guest, _):
        admin.base = reader.base = guest.base
        guest.call(LOOKUP, "POST", {"query": "公开样本"}, 401)
        reader.call(LOOKUP, "POST", {"query": "公开样本"}, 403)
        for term in ("", "@" * 5, "x" * 121, "a\nb"):
            admin.call(LOOKUP, "POST", {"query": term}, 400)
        assert admin.call(path + "/metadata") == old
        if args.live:
            first = admin.call(LOOKUP, "POST", {"query": "千与千寻"})
            film = next(c for c in first if c["id"] == "Q155653")
            assert film["year"] == 2001 and film["genres"] and film["directors"], film
            assert admin.call(LOOKUP, "POST", {"query": "千与千寻"}) == first
            works = admin.call(LOOKUP, "POST", {"query": "三体"})
            assert len({work["id"] for work in works}) >= 2
            assert old == admin.call(path + "/metadata")
            print("PASS live Wikidata Chinese film, animation, namesake works, director and genres", flush=True)
        if args.browser:
            with browser_session(guest.base, root, auth["password"]) as run:
                run(Path(__file__).with_name("film_lookup_browser.cjs"))
            saved = reader.call(path + "/metadata")
            assert (saved["title"], saved["year"], saved["genre"], saved["synopsis"]) == (
                "示例新片名", 1996, "", "另一位管理员的介绍")
            print("PASS browser failure, cancel, field selection, concurrent edit and save", flush=True)
        if args.apk:
            adb = install_emulator_apk(args)
            try:
                run_webview(args, adb, guest.base, auth, scenario="android_film_lookup.cjs")
            finally:
                adb("shell", "am", "force-stop", "dev.readerrs.app")
            saved = reader.call(path + "/metadata")
            assert saved["title"] == film["title"] and saved["year"] == 2001 and saved["genre"]
            assert saved["synopsis"] == ("另一位管理员的介绍" if args.browser else "馆员原有介绍")
            print("PASS Android APK matched live film with selected fields", flush=True)
        persisted = reader.call(path + "/metadata")
    with instance(root, args.image, videos=True) as (guest, _):
        reader.base = guest.base
        assert reader.call(path + "/metadata") == persisted
        listing = next(v for v in reader.call("/videos") if v["id"] == identity)
        assert listing["title"] == persisted["title"] and listing["progress"]["positionMs"] == 1700
        assert hashlib.sha256(file.read_bytes()).hexdigest() == identity
    print("PASS authorization, upgrade, saved metadata, original and personal playback position after restart", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--image", required=True)
    p.add_argument("--old-image")
    p.add_argument("--browser", action="store_true")
    p.add_argument("--ffmpeg", default="ffmpeg")
    p.add_argument("--live", action="store_true")
    p.add_argument("--apk", type=Path)
    p.add_argument("--adb", default="adb")
    p.add_argument("--serial")
    args = p.parse_args()
    if args.apk and not args.live:
        p.error("the Android scenario uses the public film fixture and requires --live")
    with tempfile.TemporaryDirectory(prefix="family-film-") as directory:
        exercise(Path(directory), args)
