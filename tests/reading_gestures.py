"""Exercise touch reading on a disposable shelf and the installed offline reader."""
import argparse
from io import BytesIO
import json
from pathlib import Path
import secrets
import subprocess
import tempfile
from urllib.parse import urlencode, urlsplit
from zipfile import ZipFile

from android_session import enter_room, install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, instance


def publication(fixed=False):
    buf = BytesIO()
    with ZipFile(buf, "w") as z:
        z.writestr("mimetype","application/epub+zip")
        z.writestr("META-INF/container.xml",'<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>')
        rendition='<meta property="rendition:layout">pre-paginated</meta>' if fixed else ''
        spine='<spine page-progression-direction="rtl">' if fixed else '<spine>'
        title="潮汐画册" if fixed else "海港"
        z.writestr("book.opf",f'<package version="3.0"><metadata><title>{title}</title>{rendition}</metadata><manifest>'
                   '<item id="s1" href="one.xhtml" media-type="application/xhtml+xml"/>'
                   '<item id="s2" href="two.xhtml" media-type="application/xhtml+xml"/></manifest>'
                   +spine+'<itemref idref="s1"/><itemref idref="s2"/></spine></package>')
        head='<head><meta name="viewport" content="width=390,height=640"/></head>' if fixed else ''
        z.writestr("one.xhtml",f'<html xmlns="http://www.w3.org/1999/xhtml">{head}<body><p>港口清晨。<a href="two.xhtml#note">潮汐注</a></p>'+
                   '<p>潮水将灯光送到渡口，晨雾中的轮渡开始鸣笛。</p>'*(1 if fixed else 48)+'</body></html>')
        z.writestr("two.xhtml",f'<html xmlns="http://www.w3.org/1999/xhtml">{head}<body><p id="note">注：当地的潮位。</p></body></html>')
    return buf.getvalue()


def exercise(root,args):
    with instance(root,args.image) as (guest,cid):
        login=dict(name="馆员",password=secrets.token_urlsafe(20))
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        user=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        text="\n".join(f"第{i}行，河面映出微光，轮船正要离岸。" for i in range(260))
        def add(name,content):
            book=user.call("/books?"+urlencode(dict(name=name)),"POST",content)["id"]
            user.call("/books/"+book+"/shelf","PUT",dict(on=True),204)
            return book
        book=add("渡口.txt",text.encode())
        add("海港.epub",publication())
        add("潮汐画册.epub",publication(True))
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as run:
                run(Path(__file__).with_name("reading_gestures_browser.cjs"))
                run(Path(__file__).with_name("reading_gestures_download.cjs"))
            print("PASS touch viewport and page turns, selection, saved position, focus exit, EPUB footnote, RTL fixed sheets and offline EPUB",flush=True)
        if args.apk:
            adb=install_emulator_apk(args)
            def web(mode,enter=False):
                return run_webview(args,adb,guest.base,dict(login,book=book),scenario="android_reading_gestures.cjs",
                                   enter=enter,extra_args=(mode,))
            try:
                web("download",True)
                subprocess.run(["docker","pause",cid],check=True,stdout=subprocess.DEVNULL)
                try:
                    enter_room(adb,"http://10.0.2.2:"+str(urlsplit(guest.base).port),offline=True)
                    saved=json.loads(web("touch").strip().splitlines()[-1])
                    assert saved["page"]>0 and saved["dirty"]
                finally:
                    subprocess.run(["docker","unpause",cid],check=True,stdout=subprocess.DEVNULL)
                web("sync")
                remote=user.call("/books/"+book)
                assert (remote["page"],remote["offset"])==(saved["page"],saved["offset"])
                print("PASS APK offline touchscreen, Android Back, persisted checkpoint and sync",flush=True)
            finally:
                adb("shell","am","force-stop","dev.readerrs.app")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--apk",type=Path)
    parser.add_argument("--adb",default="adb")
    parser.add_argument("--serial")
    with tempfile.TemporaryDirectory(prefix="family-gesture-") as folder:
        exercise(Path(folder),parser.parse_args())
