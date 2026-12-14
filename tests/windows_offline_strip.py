"""Check offline strip anchors and cross-device conflict decisions on a packaged server."""
import argparse
from io import BytesIO
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from PIL import Image, ImageDraw

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def landscape(n):
    # Distinct markers along a long panel expose jumps within a page.
    page = Image.new("RGB", (480, 1360), "#faf6ed")
    ink = ImageDraw.Draw(page)
    for i, (top, bottom) in enumerate([(10, 480), (492, 814), (826, 1350)]):
        tone = (n+i) % 3
        ink.rectangle((10, top, 469, bottom), ["#a3cacc", "#e9b695", "#5f7893"][tone])
        x = [340, 139, 248][tone]
        ink.ellipse((x-45, top+58, x+45, top+148), "#fff4c7")
        for j, color in enumerate(["#799b9c", "#4d777e", "#29495b", "#172d3c"]):
            y = top + (bottom-top)*(4+j)/9
            d = 36 + 17*((n+j+i) % 4)
            ink.polygon([(10, bottom), (10, y+25), (d+35, y-27), (d+150, y+38),
                         (d+265, y-46), (469, y+22), (469, bottom)], color)
        for x in range(65, 446, 25):
            h = (x*n+i*35) % 75
            ink.polygon([(x, bottom-h-32), (x-21, bottom), (x+21, bottom)], "#122634")
    asset = BytesIO()
    page.save(asset, "PNG")
    return asset.getvalue()


def exercise(root, host):
    group = prepare(root, count=5)
    with ZipFile(root / "books" / "山海.cbz", "w") as cbz:
        for i in range(5):
            cbz.writestr(f"{i}.png", landscape(30+i))
    for i in [1, 3, 5]:
        with ZipFile(group / f"第{i:03}话.cbz", "w") as cbz:
            for page in range(3):
                cbz.writestr(f"{page}.png", landscape(i*3+page))
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        assert not client.call("/books/scan", "POST", timeout=60)["failed"]
        chapters = client.call("/comic-series")[0]["chapters"]
        paths = ["/books/" + item["book"] for item in chapters]
        client.call(paths[1]+"/progress", "PUT", dict(page=2, offset=0, revision=0, imageY=6750))
        partial, = [b for b in client.call("/books") if b["title"] == "山海"]
        client.call("/books/" + partial["id"] + "/progress", "PUT", dict(page=4, revision=0, imageY=3180))
        with browser_session(guest.base, root, login["password"]) as run:
            assert "offlineStrip" in run(Path(__file__).with_name("offline_strip_browser.cjs"))
        saved = [client.call(path) for path in paths]
        assert saved[2]["page"] == 1 and abs(saved[2]["imageY"] - 4200) < 50
        assert saved[3]["page"] == 0 and abs(saved[3]["imageY"] - 6250) < 50
        assert all(saved[i]["revision"] == 0 for i in (0, 4, 5))
        partial = client.call("/books/" + partial["id"])
        assert partial["page"] == 2 and abs(partial["imageY"] - 4400) < 50
        print("PASS offline CBZ/PDF strip, anchors, missing issue, retry, conflict recovery, partial range and remote positions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
