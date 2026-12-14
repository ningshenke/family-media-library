"""Check how large comic images are retained in the packaged strip reader."""
import argparse
from io import BytesIO
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from PIL import Image, ImageDraw

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare
from windows_strip_detail import seed


def art(root, *, animations=False):
    folder = prepare(root, count=1)
    with ZipFile(folder / "第002话.cbz", "w") as archive:
        for i in range(4):
            page = Image.new("RGB", (800, 14000), "#fdfdfd")
            ink = ImageDraw.Draw(page)
            for j, color in enumerate(("#cc3322", "#33cc22", "#2233cc", "#cc3322")):
                ink.rectangle((440, j*3500, 799, j*3500+3499), color)
            for x in range(80, 320, 2):
                ink.line((x, 0, x, 13999), "black")
            ink.text((375, 11), str(i), fill="black")
            buf = BytesIO()
            page.save(buf, "PNG", compress_level=2)
            archive.writestr(f"{i}.png", buf.getvalue())
    with ZipFile(folder / "第003话.cbz", "w") as archive:
        for i in range(9):
            page = Image.new("RGB", (1920, 2400), (42+i*14, 193-i, 69))
            buf = BytesIO()
            page.save(buf, "JPEG", quality=92)
            archive.writestr(f"{i}.jpg", buf.getvalue())

    pages = [Image.new("RGB", (800, 1080), (51, 91+i*10, 182)) for i in range(12)]
    pages[0].save(folder / "第004话.pdf", save_all=True, append_images=pages[1:], resolution=72)
    if animations:
        frames = [Image.new("RGB", (1600, 2100), color) for color in ("red", "blue")]
        with ZipFile(folder / "第005话.cbz", "w") as archive:
            for fmt in ("PNG", "WEBP"):
                buf = BytesIO()
                frames[0].save(buf, fmt, save_all=True, append_images=frames[1:], duration=150, loop=0)
                archive.writestr("animated." + fmt.lower(), buf.getvalue())


def exercise(root, host):
    art(root, animations=True)
    login = dict(name="馆员", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        client, paths = seed(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("strip_pixels_browser.cjs"))
            summary = result.split("### Ran Playwright code")[0]
            print(summary, flush=True)
            assert "pixelsOK" in summary
        for i, page, y in ((2, 3, 9900), (4, 2, 1500)):
            state = client.call(paths[i])
            assert state["page"] == page and abs(state["imageY"]-y) < 16, state
        # Positions are integral CSS pixels, measured on a 390x487.5 JPEG.
        saved = client.call(paths[3])
        assert saved["page"] == 2 and abs(saved["imageY"]/10000-.20)*487.5 <= 2, saved
        assert all(client.call(paths[i])["revision"] == 0 for i in (0, 1))
        print("PASS large scans, bounded prefetch, animated pages, failure, offline and saved positions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
