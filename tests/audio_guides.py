"""Generate audio with real chapter and lyric metadata. Exercise an isolated library."""
import argparse
import html
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
from urllib.parse import urlsplit

from android_session import install_emulator_apk, run_webview, enter_room, tap_control
from browser_session import browser_session
from music_lists import until
from notebook import Client, instance


def fixtures(root, ffmpeg):
    song = root / "music/灯塔/归途.flac"
    book = root / "audiobooks/航行/第一章.m4b"
    song.parent.mkdir(parents=True)
    book.parent.mkdir(parents=True)
    def make(*args):
        subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=350:duration=45", *args], check=True)
    make("-metadata", "lyrics=海风入窗\n灯塔再见", "-c:a", "flac", str(song))
    metadata = root / "chapters.ffmeta"
    metadata.write_text(";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=18250\ntitle=靠岸\n"
                        "[CHAPTER]\nTIMEBASE=1/1000\nSTART=18250\nEND=45000\ntitle=启航\n", "utf8")
    make("-i", str(metadata), "-map_metadata", "1", "-map_chapters", "1", "-c:a", "aac", "-f", "mp4", str(book))
    return song.with_suffix(".lrc")


def mobile(args, guest, cid, login):
    adb = install_emulator_apk(args)
    origin = "http://10.0.2.2:"+str(urlsplit(guest.base).port)
    def web(mode, enter=False):
        return run_webview(args, adb, guest.base, login, scenario="android_audio_guides.cjs",
                           enter=enter, extra_args=(mode,))
    def check(first, option, ms):
        def active():
            state=adb("shell","dumpsys","media_session")
            return next((s for s in state.split("ownerPid=") if "package=dev.readerrs.app" in s and "state=PlaybackState" in s),"")
        until(lambda:"PLAYING(3)" in active(),"native playback",25)
        adb("shell","cmd","media_session","dispatch","pause")
        until(lambda:"PAUSED(2)" in active(),"pause native player",10)
        # A download can resume the checkpoint saved by the earlier online seek.
        def current_button():
            tree=adb("exec-out","uiautomator","dump","/dev/tty")
            return next((html.unescape(s) for s in re.findall(r'text="([^"]+)"',tree) if s.startswith(first.split(" · ")[0]+" · ")),None)
        until(current_button,"guide control",15)
        first=current_button()
        print("Native selection",first,"->",option,flush=True)
        tap_control(adb, "text", first)
        tap_control(adb, "text", option)
        def position():
            m=re.search(r"state=PlaybackState .*?position=(\d+)",active())
            return m and abs(int(m[1])-ms)<1500
        until(position, "native guide seek", 12)
        adb("shell","input","keyevent","KEYCODE_BACK")
    try:
        web("online",True)
        check("文件内章节 · 靠岸","0:18　启航",18250)
        web("room")
        web("download")
        subprocess.run(["docker","pause",cid],check=True,stdout=subprocess.DEVNULL)
        try:
            for mode,first,choice,ms in [("book","文件内章节 · 启航","0:00　靠岸",0),
                                          ("music","歌词 · 海岸","0:15　星河",15000)]:
                enter_room(adb,origin,offline=True)
                web(mode)
                check(first,choice,ms)
        finally:
            subprocess.run(["docker","unpause",cid],check=True,stdout=subprocess.DEVNULL)
        print("PASS Android native online chapters and server-paused offline chapter/lyric seeks",flush=True)
    finally:
        adb("shell","am","force-stop","dev.readerrs.app")


def exercise(root,args):
    sidecar=fixtures(root,args.ffmpeg)
    if args.host:
        from windows_comic_upgrade import windows_host
        service = windows_host(root, args.host, setup=True)
    else:
        service = instance(root,args.image,audio=True)
    with service as (guest,cid):
        login=dict(name="馆员",password=secrets.token_urlsafe(24))
        code=cid if args.host else subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        user=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        for library in ["music","audiobooks"]:
            assert user.call("/"+library+"/scan","POST")["failed"]==0
        def guide(kind):
            item,=user.call("/offline/media?kind="+kind)["items"]
            return item,"/offline/media/audio/"+item["id"]+"/guide"
        song,path=guide("music")
        plain=user.call(path)
        assert plain["text"]=="海风入窗\n灯塔再见" and not plain["lines"],plain
        guest.call(path,status=401)
        sidecar.write_bytes("[ar:灯塔]\n[offset:250]\n[00:00.25]海岸\n[00:15.25][00:30.25]星河".encode("gb18030"))
        assert user.call(path)["lines"]==[dict(ms=ms,text=t) for ms,t in [(0,"海岸"),(15000,"星河"),(30000,"星河")]]
        book,path=guide("audiobook")
        assert user.call(path)["chapters"]==[dict(ms=0,text="靠岸"),dict(ms=18250,text="启航")]
        grant=user.call("/audiobooks/"+book["work"]+"/play","POST")
        ticket="/play/audio/"+grant["stream"]+"/"
        guest.call(ticket+song["id"]+"/guide",status=404)
        assert guest.call(ticket+book["id"]+"/guide")==user.call(path)
        print("PASS embedded FLAC lyrics, live GB18030 LRC override and timestamp offset, M4B chapters, scoped access",flush=True)
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as run:
                run(Path(__file__).with_name("audio_guides_browser.cjs"))
            print("PASS mobile-size browser online and offline lyric/section seek and displayed position",flush=True)
        if args.apk: mobile(args,guest,cid,login)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    service = parser.add_mutually_exclusive_group(required=True)
    service.add_argument("--image")
    service.add_argument("--host",type=Path)
    parser.add_argument("--ffmpeg",required=True)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--serial")
    parser.add_argument("--adb",default="adb")
    args=parser.parse_args()
    if args.host and args.apk:
        parser.error("The native APK test pauses a Docker container and needs --image")
    with tempfile.TemporaryDirectory(prefix="family-guides-") as directory:
        exercise(Path(directory),args)
