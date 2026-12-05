"""Read directory NFO on a real household OpenList mount while retaining account and file identities."""
import argparse
from pathlib import Path
import secrets
import subprocess
import tempfile
from urllib.parse import urlencode

from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from nas_works import fixture_files
from notebook import Client, instance
from openlist import FOLDER, docker, storage, wav


def exercise(root,args):
    sample=root/"clip.mp4"
    subprocess.run([args.ffmpeg,"-hide_banner","-loglevel","error","-f","lavfi","-i",
        "color=c=blue:s=160x96:r=12","-t","8","-c:v","libx264","-pix_fmt","yuv420p","-movflags","+faststart",str(sample)],check=True)
    admin_login=dict(name="馆员",password=secrets.token_urlsafe(20))
    member_login=dict(name="读者",password=secrets.token_urlsafe(20))
    search="/library-search?"+urlencode({"q":"雨后码头","kind":"nasworks"})
    with storage(None,wav(),sample.read_bytes()) as (base,token,nas):
        fixture_files(nas)
        def write(path,xml):
            docker("exec","-i",nas,"tee","/tmp/media/"+path,data=xml.encode())
        def clip(folder,name):
            docker("exec",nas,"mkdir","-p","/tmp/media/"+folder)
            docker("exec",nas,"cp","/tmp/media/家庭短片.mp4","/tmp/media/"+folder+"/"+name+".mp4")
        for folder,name in [("电影/七号","film"),("合集","甲片"),("合集","乙片"),("已整理","片名")]:
            clip(folder,name)
        def show(title):
            return "<tvshow><title>"+title+"</title><genre>家庭</genre><year>2026</year><plot>一道渡口的故事</plot></tvshow>"
        write("甲/春潮/tvshow.nfo",show("雨后码头"))
        write("甲/春潮/第一季/season.nfo","<season><title>初航</title><seasonnumber>1</seasonnumber><plot>第一次出航。</plot></season>")
        write("甲/春潮/第二季/season.nfo","<season><title>错误季号</title><seasonnumber>7</seasonnumber></season>")
        write("乙/春潮/tvshow.nfo","<broken>")
        write("电影/七号/MOVIE.NFO","<movie><title>夜渡</title><plot>月下过江</plot></movie>")
        write("合集/movie.nfo","<movie><title>不应覆盖整目录</title></movie>")
        write("已整理/movie.nfo","<movie><title>不应覆盖专属资料</title></movie>")
        write("已整理/片名.nfo","<movie><title>单片旧资料</title></movie>")
        write("甲/春潮/第一季/第10集.nfo","<episodedetails><title>桥下灯火</title></episodedetails>")
        with instance(root,args.old_image) as (guest,box):
            code=docker("exec",box,"reader-rs-server","setup-code").decode().strip()
            admin_key=guest.call("/auth/setup","POST",dict(admin_login,code=code))["token"]
            admin=Client(guest.base,admin_key)
            admin.call("/users","POST",member_login)
            reader_key=guest.call("/auth/login","POST",member_login)["token"]
            cfg=dict(name="家庭片库",base=base,root=FOLDER,enabled=True,members=["读者"])
            lib=admin.call("/nas","POST",dict(cfg,token=token))["id"]
            catalog="/nas/"+lib
            scan=catalog+"/scan"
            old_count=admin.call(scan,"POST")["count"]
            def works(client,query):
                return client.call(catalog+"/works?"+urlencode(dict(query=query)))["items"]
            series=next(w for w in works(admin,"春潮") if w["kind"]=="series" and w["folder"]=="甲/春潮")
            work=catalog+"/works/"+series["id"]
            part=next(p for p in admin.call(work)["items"] if p["episode"]==10)
            file=catalog+"/files/"+part["id"]
            reader=Client(guest.base,reader_key)
            reader.call(work+"/favorite","PUT",{"on":True},status=204)
            reader.call(file+"/progress","PUT",{"positionMs":2300,"revision":0})
        with instance(root,args.image) as (guest,_):
            admin,reader=Client(guest.base,admin_key),Client(guest.base,reader_key)
            assert reader.call(work)["title"]=="春潮"
            result=admin.call(scan,"POST")
            assert result["count"]==old_count and result["unreadDirectoryInfo"]==2,result
            d=reader.call(work+"?season=1")
            assert d["title"]=="雨后码头" and d["favorite"] and d["resume"]["id"]==part["id"]
            assert reader.call(file+"/play","POST")["positionMs"]==2300
            assert d["directoryInfo"]["work"]["year"]==2026 and d["directoryInfo"]["seasonNames"]=={"1":"初航"}
            assert d["directoryInfo"]["season"]["synopsis"]=="第一次出航。" and len(d["items"])==3
            assert reader.call(search)["groups"][0]["items"][0]["id"]==series["id"]
            assert works(reader,"夜渡")[0]["folder"]=="电影/七号"
            assert not works(reader,"不应覆盖") and not works(reader,"错误季号")
            movie=reader.call(catalog+"/works/"+works(reader,"夜渡")[0]["id"])
            assert movie["directoryInfo"]["work"]["synopsis"]=="月下过江"
            tracks=reader.call(file+"/play","POST")["sidecars"]
            assert [a["name"] for a in tracks]==["第10集.nfo","season.nfo","tvshow.nfo"],tracks
            assert reader.call(file+"/sidecars/"+tracks[0]["id"])["info"]["title"]=="桥下灯火"
            neighbor=next(p for p in reader.call(work)["items"] if p["season"]==2)
            other=catalog+"/files/"+neighbor["id"]+"/sidecars/"+tracks[1]["id"]
            reader.call(other,status=404)
            print("PASS series, season and film info, global search, item precedence, isolated folders, invalid XML/season, stable favorite and resume",flush=True)
            if args.browser:
                with browser_session(guest.base,root,admin_login["password"]) as run:
                    run(Path(__file__).with_name("nas_directory_info_browser.cjs"))
                print("PASS mobile-width browser searched by NFO title, selected the named season and decoded the episode",flush=True)
            if args.apk:
                adb=install_emulator_apk(args)
                run_webview(args,adb,guest.base,member_login,"android_nas_directory_info.cjs")
            # Cached descriptions survive upstream listing failure, with access rechecked on every request.
            docker("exec",nas,"mv","/tmp/media","/tmp/media-paused")
            try:
                admin.call(scan,"POST",status=502)
                assert reader.call(work)["title"]=="雨后码头"
                assert reader.call(file+"/sidecars/"+tracks[2]["id"])["info"]["title"]=="雨后码头"
            finally:
                docker("exec",nas,"mv","/tmp/media-paused","/tmp/media")
            write("甲/春潮/tvshow.nfo",show("灯塔与航程"))
            docker("exec",nas,"mv","/tmp/media/甲/春潮/第一季/season.nfo","/tmp/media/甲/春潮/第一季/season.old")
            admin.call(scan,"POST")
            assert not reader.call(search)["groups"][0]["items"]
            d=reader.call(work)
            assert d["title"]=="灯塔与航程" and d["favorite"] and d["directoryInfo"]["seasonNames"]=={}
            assert d["resume"]["id"]==part["id"]
            reader.call(file+"/sidecars/"+tracks[1]["id"],status=404)
            admin.call(catalog,"PUT",dict(cfg,members=[],revision=1))
            reader.call(work,status=404)
            reader.call(file+"/sidecars/"+tracks[0]["id"],status=404)
            assert not reader.call("/library-search?"+urlencode(dict(q="灯塔与航程",kind="nasworks")))["groups"][0]["items"]
        with instance(root,args.image) as (guest,_):
            d=Client(guest.base,admin_key).call(work)
            assert d["title"]=="灯塔与航程" and d["directoryInfo"]["work"]["year"]==2026
        print("PASS cached details after a failed scan; metadata replacement, removal, revocation and service restart",flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--ffmpeg",default="ffmpeg")
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--serial")
    with tempfile.TemporaryDirectory(prefix="family-directory-info-") as folder:
        exercise(Path(folder),parser.parse_args())
