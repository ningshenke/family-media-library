"""Exercise personal music lists and live playback using generated songs only."""
import argparse
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import Request

from android_session import install_emulator_apk, run_webview, tap_control
from audio_uploads import sample
from browser_session import browser_session
from notebook import Client, HTTP, instance


def detail(user, name="queue"):
    return user.call("/music/lists/" + name)


def edit(user, list_id, op, **values):
    return user.call("/music/lists/" + list_id, "PUT",
                     dict(revision=detail(user, list_id)["revision"], op=op, **values))


def until(read, label, timeout=18):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if read():
            return
        time.sleep(.25)
    raise AssertionError(label)


def phone(args, admin, login, ids, playlist):
    adb = install_emulator_apk(args)
    try:
        run_webview(args, adb, admin.base, dict(login, playlist=playlist), scenario="android_music_queue.cjs")
        def playing(title):
            state = adb("shell", "dumpsys", "media_session")
            return "PLAYING(3)" in state and any(title in line and "description=" in line for line in state.splitlines())
        until(lambda: playing("甲曲"), "native first track")
        adb("shell", "cmd", "media_session", "dispatch", "pause")
        tap_control(adb, "text", "播放模式 · 顺序播放")
        tap_control(adb, "text", "列表循环")
        until(lambda: detail(admin)["mode"] == "all", "native repeat mode persisted")
        adb("shell", "cmd", "media_session", "dispatch", "play")
        until(lambda: playing("甲曲"), "resumed in loop mode")
        adb("shell", "input", "keyevent", "KEYCODE_SLEEP")
        queued=edit(admin, "queue", "next", track=ids["丙曲"])
        assert [t["title"] for t in queued["tracks"]]==["甲曲","丙曲","乙曲"]
        print("Android queue reordered with screen off",flush=True)
        # Wait for Android's remote queue poll before sending a lock-screen transport command.
        time.sleep(6)
        adb("shell", "cmd", "media_session", "dispatch", "next")
        try:
            until(lambda: playing("丙曲"), "locked remote next selection")
        except AssertionError:
            state=adb("shell","dumpsys","media_session")
            print([line.strip() for line in state.splitlines() if "description=" in line or "state=PlaybackState" in line][:4],flush=True)
            raise
        album = next(t["book"] for t in detail(admin)["tracks"] if t["id"] == ids["丙曲"])
        until(lambda: next(a for a in admin.call("/music/albums")["albums"] if a["id"] == album)["lastTrack"] == "丙曲",
              "cross-device album checkpoint")
        adb("shell", "cmd", "media_session", "dispatch", "previous")
        until(lambda: playing("甲曲"), "lock-screen previous")
        print("PASS Android Media3 playlist, loop selection, lock-screen remote next, previous and saved song", flush=True)
    finally:
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
        adb("shell", "wm", "dismiss-keyguard")
        adb("shell", "am", "force-stop", "dev.readerrs.app")


def exercise(args, root):
    login = dict(name="馆员", password=secrets.token_urlsafe(24))
    member = dict(name="家人", password=secrets.token_urlsafe(24))
    recordings = {}
    for album, title, duration in [("春", "甲曲", 48), ("春", "乙曲", 49), ("秋", "丙曲", 50)]:
        path = root / "music" / album / (title + ".wav")
        path.parent.mkdir(parents=True, exist_ok=True)
        recordings[title] = sample(duration)
        path.write_bytes(recordings[title])
    with instance(root, args.image, audio=True) as (guest, cid):
        code = subprocess.check_output(["docker", "exec", cid, "reader-rs-server", "setup-code"], text=True).strip()
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        admin.call("/users", "POST", member)
        user = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        admin.call("/music/scan", "POST")
        ids = {t["title"]: t["id"] for a in user.call("/music/albums")["albums"]
               for t in user.call("/music/albums/" + a["id"])["tracks"]}
        a, b, c = [ids[t] for t in ("甲曲", "乙曲", "丙曲")]
        guest.call("/music/lists", status=401)
        user.call("/music/lists", "POST", dict(name=" "), 400)
        name = user.call("/music/lists", "POST", dict(name="路上"))["id"]
        admin.call("/music/lists/" + name, status=404)
        edit(user, "favorites", "add", track=c)
        assert admin.call("/music/lists")["favorites"] == []
        for track in [a, c, a]:
            edit(user, name, "add", track=track)
        assert [r["id"] for r in detail(user, name)["tracks"]] == [a, c]
        user.call("/music/lists/" + name, "PUT", dict(op="remove", track=c, revision=0), 409)
        assert edit(user, name, "rename", name="跨专辑")["name"] == "跨专辑"
        play = user.call("/music/queue/play", "POST", dict(list=name, revision=detail(user, name)["revision"]))
        scoped = Client(guest.base, play["control"])
        plan = scoped.call("/music/player")
        assert plan["playFrom"]["chapter"] == a and len({v["book"] for v in plan["chapters"]}) == 2
        assert scoped.call("/music/player?since=" + str(plan["listRevision"]))["unchanged"]
        def stream(track):
            return HTTP.open(Request(guest.base + "/api/v1/play/audio/" + play["stream"] + "/" + track,
                                     headers={"Range": "bytes=0-43"}))
        with stream(c) as response:
            assert response.status == 206 and response.read() == recordings["丙曲"][:44]
        try:
            stream(b).close()
        except HTTPError as error:
            assert error.code == 401
        else:
            raise AssertionError("streamed a song outside the queue")
        point = dict(chapter=a, positionMs=4500, durationMs=48000, revision=plan["progress"]["revision"])
        saved = scoped.call("/music/player", "PUT", point)
        assert scoped.call("/music/player", "PUT", point) == saved
        edit(user, "queue", "next", track=b)
        def order():
            return [r["id"] for r in detail(user)["tracks"]]
        assert order() == [a, b, c]
        edit(user, "queue", "move", track=c, before=b)
        assert order() == [a, c, b]
        for mode in ("one", "all", "shuffle"):
            edit(user, "queue", "mode", mode=mode)
            assert detail(user)["mode"] == mode
        assert order()[0] == a and set(order()) == {a, b, c}
        edit(user, "queue", "mode", mode="order")
        assert order() == [a, c, b]
        path = root / "music" / "秋" / "丙曲.wav"
        path.rename(path.with_suffix(".hold"))
        rev = detail(user)["revision"]
        admin.call("/music/scan", "POST")
        assert [t["id"] for t in scoped.call("/music/player?since=" + str(rev))["chapters"]] == [a, b]
        assert not detail(user)["tracks"][1]["available"]
        path.with_suffix(".hold").rename(path)
        admin.call("/music/scan", "POST")
        recovered = user.call("/listen/recover", "POST", dict(id=play["recovery"]))
        assert recovered["revision"] == saved["revision"]
        admin.call("/listen/recover", "POST", dict(id=play["recovery"]), 404)
    with instance(root, args.image, audio=True) as (guest, _):
        user.base = admin.base = scoped.base = guest.base
        assert order() == [a, c, b] and user.call("/music/lists")["favorites"] == [c]
        second = Client(guest.base, guest.call("/auth/login", "POST", member)["token"])
        resumed = second.call("/music/queue/play", "POST", {})
        live = Client(guest.base, resumed["control"])
        pos = live.call("/music/player")["playFrom"]
        assert pos["positionMs"] == 4500 and pos["chapter"] == a
        scoped.call("/music/player", "PUT", dict(point, revision=pos["revision"], positionMs=4400), 409)
        user.call("/listen/recover", "POST", dict(id=play["recovery"]), 409)
        second.call("/auth/logout", "POST", status=204)
        live.call("/music/player", status=401)
        edit(user, name, "delete")
        assert order() == [a, c, b] and path.read_bytes() == recordings["丙曲"]
        print("PASS private playlists, scoped streams, order and modes, file loss/recovery, persistence and concurrent playback", flush=True)
        if args.browser:
            with browser_session(guest.base, root, login["password"]) as run:
                assert "played" in run(Path(__file__).with_name("music_lists_browser.cjs"))
            print("PASS Edge cross-album controls and real audio transitions", flush=True)
        if args.serial:
            name = admin.call("/music/lists", "POST", dict(name="手机歌单"))["id"]
            for track in (a, b, c):
                edit(admin, name, "add", track=track)
            edit(admin, "queue", "mode", mode="order")
            phone(args, admin, login, ids, name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--browser", action="store_true")
    parser.add_argument("--adb", default="adb")
    parser.add_argument("--serial")
    parser.add_argument("--apk", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="family-song-lists-") as tmp:
        exercise(args, Path(tmp))
