"""Check cover authorization, download identity and cold access with generated audio."""
import argparse
import base64
from io import BytesIO
from pathlib import Path
import secrets
import tempfile

from PIL import Image

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_sound import add_lyrics, prepare, seed


def decoded(payload):
    assert set(payload) == {"etag", "art"}
    data = base64.b64decode(payload["art"], validate=True)
    assert len(data) <= 96 * 1024
    with Image.open(BytesIO(data)) as picture:
        assert picture.format == "JPEG" and max(picture.size) <= 440 and not picture.getexif()
        picture.verify()
    return data


def exercise(root, host):
    prepare(root)
    add_lyrics(root)
    login = dict(name="馆员", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        client, books, albums, tracks = seed(guest, code, login)
        song = tracks["潮声"]
        path = "/offline/media/audio/"+song+"/art"
        guest.call(path,status=401)
        result = client.call(path)
        assert decoded(result)
        assert not client.call("/offline/media/audio/"+tracks["雪线序曲"]+"/art")["art"]
        assert not client.call("/offline/media/audio/"+tracks["山雀"]+"/art")["art"]
        queue = client.call("/music/queue/play","POST",{})
        stream = "/play/audio/"+queue["stream"]+"/"
        assert guest.call(stream+song+"/art")==result
        guest.call(stream+tracks["纸船"]+"/art",status=401)
        book = books["山居笔记"]
        chapter = client.call("/audiobooks/"+book+"/chapters")["chapters"][0]["id"]
        ticket = client.call("/audiobooks/"+book+"/play","POST")
        stream = "/play/audio/"+ticket["stream"]+"/"
        assert decoded(guest.call(stream+chapter+"/art"))
        guest.call(stream+song+"/art",status=404)
        guest.call("/play/audio/"+ticket["control"]+"/"+chapter+"/art",status=401)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("player_lyrics_browser.cjs"))
            assert "lyricsOK" in result.split("### Ran Playwright code")[0]
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("player_art_browser.cjs"))
            assert "artOK" in result.split("### Ran Playwright code")[0]
        print("PASS lyrics, paused and playing seeks, manual scroll, rejoin, queue and cleanup")
        with (root/"music/港湾/潮声.wav").open("ab") as changed:
            changed.write(b"changed")
        client.call(path,status=409)
        print("PASS cover scope, bounded image, missing and changed files, device storage and cleanup")


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host",type=Path,required=True)
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp),parser.parse_args().host)
