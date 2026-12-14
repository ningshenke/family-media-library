"""Exercise chapter reading and externally relocated image books on synthetic comics."""
import argparse
from contextlib import contextmanager
from pathlib import Path
import secrets
import subprocess
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from comic_groups import picture, pictures
from notebook import Client, instance
from originals import files


def pdf(shade, *, padding=0):
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>"]
    for _ in range(2):
        objects.append(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 240] /Resources << >> /Contents 5 0 R >>")
    paint = f"{shade} g 5 5 145 220 re f".encode()
    objects.append(b"<< /Length "+str(len(paint)).encode()+b" >>\nstream\n"+paint+b"\nendstream")
    if padding:
        objects.append(f"<< /Length {padding} >>\nstream\n".encode() + bytes(padding) + b"\nendstream")
    data = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for number, body in enumerate(objects,1):
        offsets.append(len(data))
        data.extend(f"{number} 0 obj\n".encode()+body+b"\nendobj\n")
    start = len(data)
    data.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    for offset in offsets[1:]:
        data.extend(f"{offset:010d} 00000 n \n".encode())
    data.extend(f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF".encode())
    return data


def check_strip(admin, other, book):
    path="/books/"+book
    current=admin.call(path)
    old=other.call(path)
    write=dict(page=0,offset=0,imageY=4375,revision=current["revision"])
    for change in [dict(imageY=10000),dict(offset=1)]:
        admin.call(path+"/progress","PUT",{**write,**change},status=400)
    result=admin.call(path+"/progress","PUT",write)
    admin.call(path+"/progress","PUT",dict(write,imageY=9021),status=409)
    same=admin.call(path)
    assert same["imageY"]==4375 and same["revision"]==result["revision"]
    assert (other.call(path)["imageY"],other.call(path)["revision"])==(old["imageY"],old["revision"])
    # Old clients save normal page positions. Never attach an earlier image
    # offset to such a revision, but retain it when reading history.
    admin.call(path+"/progress","PUT",dict(page=1,offset=0,revision=same["revision"]))
    assert admin.call(path)["imageY"] is None
    history=admin.call(path+"/progress/history")
    assert "imageY" not in history[0] and history[1]["imageY"]==4375


@contextmanager
def docker_host(root, image, *, setup=False):
    with instance(root, image) as (guest, cid):
        code = None
        if setup:
            code = subprocess.check_output(
                ["docker", "exec", cid, "reader-rs-server", "setup-code"], text=True
            ).strip()
        yield guest, code


def exercise(root, args, host=docker_host):
    books = root/"books"
    album = books/"绘本"
    album.mkdir(parents=True)
    for index, name in enumerate(["第010话", "封面", "第002话", "第001话", "说明"]):
        (album/(name+".pdf")).write_bytes(pdf(index/10))
    for i, name in enumerate(["甲/风","乙/雨"]):
        folder = books/name
        folder.mkdir(parents=True)
        for page in (1,2):
            (folder/f"{page}.png").write_bytes(picture(i*40+page))
    login = {"name":"馆员","password":secrets.token_urlsafe(24)}
    with ZipFile(books/"多页.cbz","w") as cbz:
        for i in range(16):
            cbz.writestr(f"{i:02}.png",picture(90+i))
    with host(root,args.old_image,setup=True) as (guest,code):
        admin=Client(guest.base,guest.call("/auth/setup","POST",dict(login,code=code))["token"])
        admin.call("/books/scan","POST")
        old=files(admin,"books")
        for name in ("甲/风","乙/雨"):
            id=old[name]["id"]
            admin.call("/books/"+id+"/progress","PUT",dict(page=1,offset=0,revision=0))
            admin.call("/books/"+id+"/bookmarks","POST",dict(page=1,offset=0))
    (books/"合放").mkdir()
    for src,dst in [("甲/风","合放/春"),("乙/雨","合放/夏"),("绘本","新书名")]:
        (books/src).rename(books/dst)
    with host(root,args.image) as (guest,_):
        admin.base=guest.base
        guest.call("/comic-series",status=401)
        for _ in range(2):
            assert admin.call("/books/scan","POST")["failed"]==0
            catalog=files(admin,"books")
            for src,dst in [("甲/风","合放/春"),("乙/雨","合放/夏")]:
                id=old[src]["id"]
                assert catalog[dst]["id"]==id and src not in catalog
                assert len(pictures(admin,id))==2 and admin.call("/books/"+id)["page"]==1
                assert admin.call("/me/bookmarks?book="+id)
            group,=admin.call("/comic-series")
            assert group["folder"]=="新书名"
            assert [c["number"] for c in group["chapters"]]==[None,1,2,10]
            assert all(old["绘本/"+c["label"]+".pdf"]["id"]==c["book"] for c in group["chapters"])
        print("PASS repeated scans preserve independent comic IDs, page images, bookmarks, and PDF issue order",flush=True)
        if args.browser:
            with browser_session(guest.base,root,login["password"]) as run:
                assert "resumed" in run(Path(__file__).with_name("comic_series_browser.cjs"))
            print("PASS browser switched issues and resumed on the saved page",flush=True)
            with browser_session(guest.base,root,login["password"]) as run:
                assert "stripResumed" in run(Path(__file__).with_name("comic_strip_browser.cjs"))
            print("PASS continuous reading across issues, resize, backward scroll and paged mode",flush=True)
            with browser_session(guest.base,root,login["password"]) as run:
                assert "retryAndConflict" in run(Path(__file__).with_name("comic_strip_failure.cjs"))
            print("PASS corrupt image, interrupted save, retry and competing progress",flush=True)
        member={"name":"读者","password":secrets.token_urlsafe(24)}
        admin.call("/users","POST",member)
        other=Client(guest.base,guest.call("/auth/login","POST",member)["token"])
        for fmt in ("comic-dir","cbz","pdf"):
            book=next(b for b in admin.call("/books") if b["format"]==fmt)
            check_strip(admin,other,book["id"])
        print("PASS image position boundaries, member isolation, stale clients and history",flush=True)
        return admin.token, group


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--old-image",required=True)
    parser.add_argument("--browser",action="store_true")
    with tempfile.TemporaryDirectory() as directory:
        exercise(Path(directory),parser.parse_args())
