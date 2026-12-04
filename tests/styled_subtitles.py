"""Render generated ASS art and an original test font through actual video playback."""
import argparse
import hashlib
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from android_session import install_emulator_apk, run_webview
from browser_session import browser_session
from notebook import Client, HTTP, instance
from originals import scan_video

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
from rollback_to_0_86 import rollback

WIDTH,HEIGHT=160,96
SCRIPT = r"""[Script Info]
ScriptType: v4.00+
PlayResX: 160
PlayResY: 96
ScaledBorderAndShadow: yes
[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Default,Family Fixture,16,&H0000FFFF,&H00FF00FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
Dialogue: 0,0:00:00.40,0:00:02.00,Default,,0,0,0,,{\an7\pos(10,10)\p1\1c&H0000FF&}m 0 0 l 50 0 50 19 0 19
Dialogue: 1,0:00:00.70,0:00:01.50,Default,,0,0,0,,{\an7\pos(14,12)\p1\1c&HFF0000&}m 0 0 l 14 0 14 12 0 12
Dialogue: 0,0:00:00.50,0:00:01.50,Default,,0,0,0,,{\an7\move(10,42,110,42)\p1\1c&H00FF00&\fad(200,200)}m 0 0 l 10 0 10 12 0 12
Dialogue: 0,0:00:00.40,0:00:02.00,Default,,0,0,0,,{\an7\pos(80,6)\kf120}XXXXX
Dialogue: 0,0:00:00.40,0:00:02.00,Default,,0,0,0,,{\fnNoto Sans CJK SC\pos(30,62)\1c&HFFFFFF&}中文
"""

SSA = """[Script Info]
ScriptType: v4.00
PlayResX: 160
PlayResY: 96
[V4 Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,TertiaryColour,BackColour,Bold,Italic,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,AlphaLevel,Encoding
Style: Default,Noto Sans CJK SC,22,65535,255,0,0,0,0,1,0,0,2,0,0,8,0,1
[Events]
Format: Marked,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
Dialogue: Marked=0,0:00:00.40,0:00:01.60,Default,,0,0,0,,旧版字幕
"""


def fixture_font(path):
    font=FontBuilder(1000,isTTF=True)
    font.setupGlyphOrder([".notdef","X"]);font.setupCharacterMap({88:"X"})
    pen=TTGlyphPen(None)
    for x,y in ((0,100),(800,100),(800,300),(230,300),(230,850),(0,850)):
        if (x,y)==(0,100):pen.moveTo((x,y))
        else:pen.lineTo((x,y))
    pen.closePath()
    font.setupGlyf({".notdef":TTGlyphPen(None).glyph(),"X":pen.glyph()})
    font.setupHorizontalMetrics({g:(900,0) for g in (".notdef","X")})
    font.setupHorizontalHeader(ascent=900,descent=-100)
    font.setupNameTable({"familyName":"Family Fixture","styleName":"Regular","psName":"FamilyFixture-Regular","fullName":"Family Fixture Regular"})
    font.setupOS2(sTypoAscender=900,sTypoDescender=-100,usWinAscent=900,usWinDescent=100)
    font.setupPost();font.save(path)


def fixtures(ffmpeg,root):
    videos=root/"videos";videos.mkdir()
    fixture_font(root/"fixture.ttf")
    script=root/"styled.ass";script.write_text(SCRIPT,encoding="utf8")
    mp4=videos/"外置影片.mp4";movie=videos/"内嵌影片.mkv"
    def ff(*args):subprocess.run([ffmpeg,"-v","error","-nostdin",*args],cwd=root,check=True)
    ff("-f","lavfi","-i","color=black:s=160x96:r=20:d=3","-f","lavfi","-i","sine=frequency=250:duration=3","-c:v","libx264","-threads","1","-c:a","aac",str(mp4))
    ff("-i",str(mp4),"-i",str(script),"-map","0:v","-map","0:a","-map","1:s","-c","copy","-attach","fixture.ttf",
       "-metadata:s:t:0","mimetype=application/x-truetype-font","-metadata:s:t:0","filename=fixture.ttf",str(movie))
    sidecar=videos/"外置影片.中文.ass";sidecar.write_bytes(SCRIPT.replace("中文","家人").encode("gb18030"))
    webm=videos/"家庭短片.webm"
    ff("-i",str(mp4),"-an","-c:v","libvpx-vp9","-threads","1","-deadline","realtime",str(webm))
    (videos/"家庭短片.ass").write_bytes(script.read_bytes())
    return movie,mp4,sidecar,webm

def rgb(ffmpeg,path,extra="fps=20"):
    return subprocess.check_output([ffmpeg,"-v","error","-i",str(path),"-map","0:v","-vf",extra,"-pix_fmt","rgb24","-f","rawvideo","pipe:1"],cwd=path.parent)

def pixels(data,frame):
    start=WIDTH*HEIGHT*3*frame
    return [tuple(data[i:i+3]) for i in range(start,start+WIDTH*HEIGHT*3,3)]

def inspect(data):
    def at(t,x,y):return pixels(data,t)[y*WIDTH+x]
    def green(t):return [(i%WIDTH,i//WIDTH,c[1]) for i,c in enumerate(pixels(data,t)) if 40<=i//WIDTH<=57 and c[1]>45 and c[1]>c[0]+25]
    assert len(data)>=55*WIDTH*HEIGHT*3
    assert max(at(2,18,16))<20 and max(at(44,18,16))<20
    r,g,b=at(12,18,16);assert r>160 and b<64,(r,g,b)
    r,g,b=at(21,18,16);assert b>160 and r<64,(r,g,b)
    g1,g2=green(14),green(24)
    assert g1 and g2 and min(p[0] for p in g2)>min(p[0] for p in g1)+28
    assert max(p[2] for p in green(11))<max(p[2] for p in g1)-45
    white=sum(min(c)>150 for i,c in enumerate(pixels(data,20)) if i//WIDTH>60)
    assert white>8,white

def font_mask(data,t):
    return {i for i,c in enumerate(pixels(data,t)) if i%WIDTH>=78 and i//WIDTH<32 and max(c)>120}

def check_attachment(data,reference):
    mask=font_mask(data,20);expected=font_mask(reference,20)
    assert len(mask)>60 and len(mask & expected)/len(mask | expected)>.83,(len(mask),len(expected))
    def yellow(t):
        px=pixels(data,t)
        return sum(px[i][0]>110 and px[i][1]>110 and px[i][2]<100 for i in font_mask(data,t))
    assert yellow(27)>yellow(13)+24,(yellow(13),yellow(27))


def exercise(args,root):
    movie,mp4,sidecar,webm=fixtures(args.ffmpeg,root)
    embedded="/videos/"+hashlib.sha256(movie.read_bytes()).hexdigest()
    external="/videos/"+hashlib.sha256(mp4.read_bytes()).hexdigest()
    reference=subprocess.check_output([args.ffmpeg,"-v","error","-i",str(mp4),"-vf","ass=styled.ass:fontsdir=.,fps=20","-pix_fmt","rgb24","-f","rawvideo","pipe:1"],cwd=root)
    inspect(reference)
    auth=dict(name="馆员",password=secrets.token_urlsafe(24))
    family=dict(name="家人",password=secrets.token_urlsafe(24))
    with instance(root,args.old_image,videos=True) as (guest,cid):
        code=subprocess.check_output(["docker","exec",cid,"reader-rs-server","setup-code"],text=True).strip()
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(auth,code=code))["token"])
        admin.call("/users","POST",family)
        other=Client(guest.base,guest.call("/auth/login","POST",family)["token"])
        scan_video(admin);admin.call("/settings/media","PUT",dict(readEmbeddedSubtitles=True),204)
        legacy,=admin.call(embedded+"/subtitles")["tracks"]
        admin.call(embedded+"/subtitle-choice","PUT",dict(track=legacy["id"],revision=0))
    with instance(root,args.image,videos=True) as (guest,_):
        admin.base=other.base=guest.base;scan_video(admin)
        menu="/subtitles?picture=true&styled=true"
        def play(route,track="selected",user=admin):
            return user.call(route+"/play?"+urlencode(dict(picture=track,styled="true")),"POST")
        def frames(grant,name):
            with HTTP.open(guest.base+grant["src"]) as response:
                clip=root/(name+".mp4");clip.write_bytes(response.read());tag=response.headers["ETag"]
            with HTTP.open(Request(guest.base+grant["src"],headers={"Range":"bytes=5-40","If-Range":tag})) as response:
                assert response.status==206 and response.read()==clip.read_bytes()[5:41]
            data=rgb(args.ffmpeg,clip);inspect(data);return data
        item,=admin.call(embedded+menu)["tracks"]
        assert item["styled"] and item["id"]==legacy["id"] and "原排版" in item["label"]
        assert "文本" in admin.call(embedded+"/subtitles?picture=true")["tracks"][0]["label"]
        assert not admin.call(embedded+"/play?picture=selected","POST")["styled"]
        rendered=play(embedded);assert rendered["styled"] and rendered["picture"]==item["id"]
        check_attachment(frames(rendered,"attached"),reference)
        assert not play(embedded,user=other)["styled"]
        file,=admin.call(external+menu)["tracks"]
        assert file["styled"] and not admin.call(external+"/subtitles")["tracks"]
        frames(play(external,file["id"]),"sidecar")
        short="/videos/"+hashlib.sha256(webm.read_bytes()).hexdigest()
        local,=admin.call(short+menu)["tracks"]
        frames(play(short,local["id"]),"webm-sidecar")
        admin.call("/settings/media","PUT",dict(readEmbeddedSubtitles=False),204)
        assert not play(embedded)["styled"]
        frames(play(external,file["id"]),"external-with-embed-disabled")
        admin.call("/settings/media","PUT",dict(readEmbeddedSubtitles=True),204)
        saved=sidecar.read_bytes();sidecar.write_bytes(saved+b"\n")
        admin.call(external+"/play?picture="+file["id"]+"&styled=true","POST",status=409)
        sidecar.write_bytes(saved)
        body=SCRIPT.encode("utf8")
        other.call(external+"/subtitles?name=upload.ass","POST",body,status=403)
        upload=admin.call(external+"/subtitles?name=upload.ass","POST",body)["id"]
        uploaded=play(external,upload);frames(uploaded,"upload")
        admin.call(external+"/subtitles/"+upload,"DELETE",status=204)
        try:HTTP.open(guest.base+uploaded["src"])
        except HTTPError as e:assert e.code==401
        else:raise AssertionError("Removed upload still played")
        print("PASS timed masks, moving and fading vectors, layers, karaoke and attached font; sidecar and upload, account and setting isolation",flush=True)
        if args.browser:
            with browser_session(guest.base,root,auth["password"]) as run:run(Path(__file__).with_name("styled_subtitles_browser.cjs"))
            print("PASS Edge selected, disabled, resumed and reopened downloaded ASS offline",flush=True)
        if args.apk:
            adb=install_emulator_apk(args)
            try:run_webview(args,adb,guest.base,auth,scenario="android_styled_subtitles.cjs")
            finally:adb("shell","am","force-stop","dev.readerrs.app")
            print("PASS installed Android client displayed and cleared the animated subtitle",flush=True)
        keep=admin.call(external+"/subtitles?name=keep.ssa","POST",SSA.encode("utf8"))["id"]
        def check_ssa(grant,base_url):
            clip=root/"legacy-format.mp4"
            with HTTP.open(base_url+grant["src"]) as response:clip.write_bytes(response.read())
            data=rgb(args.ffmpeg,clip)
            def yellow(n):return sum(c[0]>140 and c[1]>140 and c[2]<90 for c in pixels(data,n))
            assert yellow(3)==0 and yellow(22)>40 and yellow(43)==0
        check_ssa(play(external,keep),guest.base)
    previous=root/"previous";previous.mkdir();rollback(root/"data"/"reader.sqlite3",previous/"data")
    shutil.copytree(root/"videos",previous/"videos")
    with instance(previous,args.old_image,videos=True) as (guest,_):
        admin.base=guest.base
        try:HTTP.open(guest.base+rendered["src"])
        except HTTPError as e:assert e.code==401
        else:raise AssertionError("Old image accepted an ASS ticket")
        assert admin.call(embedded+"/subtitles")["selected"]==legacy["id"]
        assert not admin.call(external+"/subtitles")["tracks"]
        scan_video(admin);assert not admin.call(external+"/subtitles")["tracks"]
    with instance(previous,args.image,videos=True) as (guest,_):
        admin.base=guest.base;assert play(embedded)["styled"]
        assert any(t["id"]==keep and t["uploaded"] for t in admin.call(external+menu)["tracks"])
        check_ssa(play(external,keep),guest.base)
    print("PASS downgrade, saved track and re-upgrade",flush=True)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    for arg in ("ffmpeg","old-image","image"):p.add_argument("--"+arg,required=True)
    p.add_argument("--browser",action="store_true");p.add_argument("--apk",type=Path);p.add_argument("--serial");p.add_argument("--adb",default="adb")
    with tempfile.TemporaryDirectory(prefix="family-ass-") as tmp:exercise(p.parse_args(),Path(tmp))
