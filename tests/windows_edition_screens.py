"""Verify that the publisher's reflowable text fits a phone and reopens at the same character."""
import argparse
import base64
from io import BytesIO
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode
from zipfile import ZipFile

from browser_session import browser_session
from notebook import Client
from reading_gestures import publication
from windows_comic_upgrade import windows_host


def sample(guest, code, login, mode=None):
    art = "boat.svg" if mode else "boat.png"
    mime = "image/svg+xml" if mode else "image/png"
    css = "body{font-size:19px;line-height:1.8} p{margin:12px 0}"
    if mode:
        font = "font-size:32px;line-height:1.08" if mode == "horizontal-tb" else "font-size:24px;line-height:1.4"
        css = "body{" + font + ";writing-mode:" + mode + "} p{margin:15px 0} img{width:202px;height:1250px}"
    token = guest.call("/auth/setup", "POST", dict(login, code=code))["token"]
    user = Client(guest.base, token)
    out = BytesIO()
    with ZipFile(BytesIO(publication())) as original, ZipFile(out, "w") as book:
        for name in original.namelist():
            text = original.read(name).decode()
            if name == "book.opf":
                text = text.replace("</manifest>", f'<item id="pic" href="{art}" media-type="{mime}"/></manifest>')
            if name == "one.xhtml":
                first = text.split("</p>")[0] + "</p>"
                text = first.replace("<body>", f'<head><style>{css}</style></head><body>')
                for i in range(5 if mode else 15):
                    words = "".join(f"{i:02}{j:02}河水漫过𠮷祥桥，船夫解开绳结。" for j in range(12))
                    text += f"<p>{words}</p>"
                    if i == 1:
                        text += f'<p><img alt="渡口插图" width="210" height="155" src="{art}"/></p>'
                text += "</body></html>"
            book.writestr(name, text)
        if mode:
            book.writestr(art, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 202 1250" width="202" height="1250">'
                          '<rect width="202" height="1250" fill="#d7e8e8"/>'
                          '<path d="M100 10 L10 260 L180 550 L35 910 L100 1240" stroke="#1d6656" stroke-width="9" fill="none"/></svg>')
        else:
            book.writestr(art, base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
    path = "/books/"+user.call("/books?"+urlencode({"name":"海港.epub"}), "POST", out.getvalue())["id"]
    user.call(path + "/shelf","PUT",dict(on=True),204)
    user.call(path + "/progress","PUT",dict(page=0,offset=0,revision=0))
    return user, path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--art", action="store_true", help="Exercise tall illustrations and vertical writing")
    args = parser.parse_args()
    cases = ["horizontal-tb", "vertical-rl", "vertical-lr"] if args.art else [None]
    for mode in cases:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            login = dict(name="馆员", password=secrets.token_hex(14))
            with windows_host(root, args.host, setup=True) as (guest, code):
                user, path = sample(guest, code, login, mode)
                with browser_session(guest.base, root, login["password"]) as run:
                    scenario = "edition_art_browser.cjs" if mode else "edition_screens_browser.cjs"
                    report = run(Path(__file__).with_name(scenario)).split("### Ran Playwright code")[0]
                    if mode:
                        assert "artOK" in report and mode in report and "1148" in report, report
                        print("PASS online and offline EPUB, large illustration, zoom, final lines and resume", mode)
                    else:
                        assert "screensOK" in report and user.call(path)["offset"] > 0
                        print("PASS whole EPUB lines, illustration, swipe, chapter boundary, rotation, offline reopen and theme")
