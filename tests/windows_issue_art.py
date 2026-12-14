"""Exercise actual chapter thumbnails on a disposable packaged Windows server."""
import argparse
from io import BytesIO
from pathlib import Path
from random import Random
import secrets
import tempfile
from urllib.request import Request

from PIL import Image, ImageStat

from browser_session import browser_session
from notebook import Client, HTTP
from windows_comic_upgrade import windows_host
from windows_offline_strip import landscape


def volumes(root):
    folder = root / "books" / "溪山游记"
    folder.mkdir(parents=True)
    for n in range(1, 12):
        art = Image.open(BytesIO(landscape(n)))
        path = folder / f"第{n:03}话.pdf"
        other = Image.open(BytesIO(landscape(n + 2)))
        if n == 6:
            # A real scanned PDF exceeding the old browser preview limit.
            other = Image.frombytes("RGB", (2400, 2400), Random(582).randbytes(2400*2400*3))
        art.save(path, save_all=True, quality=93, append_images=[other])
    large = folder / "第006话.pdf"
    assert large.stat().st_size > 4*1024*1024
    return large


def exercise(root, host):
    large = volumes(root)
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not admin.call("/books/scan", "POST", timeout=90)["failed"]
        chapters = admin.call("/comic-series")[0]["chapters"]
        assert len(chapters) == 11
        path = "/books/"+chapters[5]["book"]
        admin.call(path+"/progress", "PUT", dict(page=0, imageY=2500, revision=0))
        admin.call("/users", "POST", dict(login, name="家人"))
        guest.call(path+"/preview", status=401)

        def preview():
            request = Request(guest.base+"/api/v1"+path+"/preview", headers={"Authorization": "Bearer "+admin.token})
            with HTTP.open(request, timeout=15) as reply:
                assert reply.headers["Content-Type"] == "image/jpeg"
                assert reply.headers["Cache-Control"] == "private, no-store"
                return reply.read()

        jpeg = preview()
        art = Image.open(BytesIO(jpeg))
        assert 0 < art.width <= 256 and 0 < art.height <= 400
        assert min(ImageStat.Stat(art).stddev) > 15 and len(jpeg) < 256*1024
        assert preview() == jpeg
        print("PASS first-page JPEG, anonymous denial, stable cache", large.stat().st_size, "->", len(jpeg), flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("issue_art.cjs"))
            assert "issueArtOK" in result.split("### Ran Playwright code")[0]
        assert admin.call(path)["revision"] == 1
        assert admin.call("/books/"+chapters[4]["book"])["revision"] > 0
        large.write_bytes((large.parent / "第002话.pdf").read_bytes())
        admin.call(path+"/preview", status=404)
        print("PASS opt-out per member, range change, failed preview, opening and changed original")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args().host)
