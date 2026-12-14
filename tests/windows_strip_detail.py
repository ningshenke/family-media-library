"""Exercise full-height scans in the packaged online and disconnected strip reader."""
import argparse
from pathlib import Path
import secrets
import tempfile

from PIL import Image, ImageDraw

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def long_pages(root):
    group = prepare(root, count=3)
    # The narrow ink strokes are above the full-page preview's resolution.
    page = Image.new("RGB", (800, 14000), "white")
    ink = ImageDraw.Draw(page)
    for y, color in enumerate(["#cc3322", "#33cc22", "#2233cc", "#cc3322"]):
        ink.rectangle((440, 3500*y, 799, 3500*y+3499), color)
    for x in range(80, 320, 2):
        ink.line((x, 0, x, 13999), "black")
    end = Image.new("RGB", (800, 14000), "#33cc22")
    page.save(group / "第002话.pdf", save_all=True, append_images=[end], quality=96, resolution=72)


def seed(guest, code, account):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(account, code=code))["token"])
    assert not client.call("/books/scan", "POST", timeout=60)["failed"]
    chapters = client.call("/comic-series")[0]["chapters"]
    paths = ["/books/" + issue["book"] for issue in chapters]
    client.call(paths[2]+"/progress", "PUT", dict(revision=0, page=0, imageY=1000))
    return client, paths


def exercise(root, host):
    long_pages(root)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client, paths = seed(guest, code, login)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("strip_detail_browser.cjs"))
            summary = result.split("### Ran Playwright code")[0]
            assert "detailOK" in summary, summary
            print(summary)
        state = client.call(paths[2])
        assert state["page"] == 0 and abs(state["imageY"]-6100) < 8, state
        assert all(client.call(paths[i])["revision"] == 0 for i in (0, 1, 3))
        print("PASS long PDF detail, scale, fallback, offscreen release and offline resume")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
