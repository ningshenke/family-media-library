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


def sample(guest, code, login):
    token = guest.call("/auth/setup", "POST", dict(login, code=code))["token"]
    user = Client(guest.base, token)
    out = BytesIO()
    with ZipFile(BytesIO(publication())) as original, ZipFile(out, "w") as book:
        for name in original.namelist():
            text = original.read(name).decode()
            if name == "book.opf":
                text = text.replace("</manifest>", '<item id="pic" href="boat.png" media-type="image/png"/></manifest>')
            if name == "one.xhtml":
                first = text.split("</p>")[0] + "</p>"
                text = first.replace("<body>", '<head><style>body{font-size:19px;line-height:1.8} p{margin:12px 0}</style></head><body>')
                for i in range(15):
                    words = "".join(f"{i:02}{j:02}河水漫过𠮷祥桥，船夫解开绳结。" for j in range(12))
                    text += f"<p>{words}</p>"
                    if i == 1:
                        text += '<p><img alt="渡口插图" width="210" height="155" src="boat.png"/></p>'
                text += "</body></html>"
            book.writestr(name, text)
        book.writestr("boat.png",base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
    path = "/books/"+user.call("/books?"+urlencode({"name":"海港.epub"}), "POST", out.getvalue())["id"]
    user.call(path + "/shelf","PUT",dict(on=True),204)
    user.call(path + "/progress","PUT",dict(page=0,offset=0,revision=0))
    return user, path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        login = dict(name="馆员", password=secrets.token_hex(14))
        with windows_host(root, args.host, setup=True) as (guest, code):
            user, path = sample(guest, code, login)
            with browser_session(guest.base, root, login["password"]) as run:
                report = run(Path(__file__).with_name("edition_screens_browser.cjs"))
                assert "screensOK" in report.split("### Ran Playwright code")[0]
            assert user.call(path)["offset"] > 0
            print("PASS whole EPUB lines, illustration, swipe, chapter boundary, rotation, offline reopen and theme")
